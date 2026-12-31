import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createNodeRedisClient,
  IRedisClient,
  JobsOptions,
  Queue,
} from 'bullmq';
import type { RedisClientType } from 'redis';

import { MetricsService } from '../../../metrics/metrics.service';
import { analyticsConfig } from '../analytics.config';
import { AnalyticsRedisService } from '../analytics-redis.service';

export const ANALYTICS_EVENTS_QUEUE = 'analytics-events';
export const ANALYTICS_EVENTS_JOB = 'events';
export const BATCH_MAX_EVENTS = 50;
export const BATCH_MAX_WAIT_MS = 1_000;

const JOB_OPTIONS: JobsOptions = {
  // A failed job (database or Redis down) is tried again after the writer's own delay, 1 s
  // doubling to 60 s: 60 attempts last about an hour before the job is moved to failed.
  attempts: 60,
  // Not a BullMQ type, so BullMQ asks the writer's backoffStrategy for the delay.
  backoff: { type: 'analytics-writer' },
  removeOnComplete: true,
  removeOnFail: { count: 10_000 },
};

@Injectable()
export class AnalyticsEventQueue implements OnModuleDestroy {
  private readonly logger = new Logger(AnalyticsEventQueue.name);
  private readonly enabled: boolean;
  private batch: Record<string, unknown>[] = [];
  private timer: NodeJS.Timeout | null = null;
  private queue: Queue | null = null;
  private connection: IRedisClient | null = null;

  constructor(
    config: ConfigService,
    private readonly redis: AnalyticsRedisService,
    private readonly metrics: MetricsService,
  ) {
    this.enabled = analyticsConfig(config).v2Enabled;
  }

  /**
   * Adds `event` to the batch. It is not checked against its contract here: producers are
   * tested against it, and the database refuses what still breaks it (the writer README).
   */
  enqueue(event: Record<string, unknown>): void {
    if (!this.enabled) return;
    this.batch.push(event);
    if (this.batch.length >= BATCH_MAX_EVENTS) {
      void this.flush();
    } else if (!this.timer) {
      this.timer = setTimeout(() => void this.flush(), BATCH_MAX_WAIT_MS);
      this.timer.unref();
    }
  }

  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const events = this.batch;
    this.batch = [];
    if (events.length === 0) return;

    const client = this.redis.client;
    // BullMQ waits for a connection that is not ready instead of failing:
    // while Redis is down, drop at once.
    if (!client?.isReady) {
      this.metrics.recordAnalyticsEvents('dropped', events.length);
      return;
    }
    let queue: Queue | null = null;
    try {
      queue = this.queue ??= this.createQueue(client);
      await queue.add(ANALYTICS_EVENTS_JOB, { events });
      this.metrics.recordAnalyticsEvents('queued', events.length);
    } catch (error) {
      this.metrics.recordAnalyticsEvents('dropped', events.length);
      this.logger.warn(`analytics-events: batch dropped: ${String(error)}`);
      // BullMQ sets up its connection once; after a failure start a new Queue.
      if (queue && this.queue === queue) this.queue = null;
      void queue?.close().catch(() => undefined);
    }
  }

  private createQueue(client: RedisClientType): Queue {
    // One adapter for every Queue: each adapter adds listeners to the shared
    // client, and one left without an error listener crashes the process.
    if (!this.connection) {
      this.connection = createNodeRedisClient(client);
      this.connection.on('error', () => undefined);
    }
    const queue = new Queue(ANALYTICS_EVENTS_QUEUE, {
      connection: this.connection,
      defaultJobOptions: JOB_OPTIONS,
      skipVersionCheck: true,
    });
    // Without a listener an error event would crash the process.
    queue.on('error', () => undefined);
    return queue;
  }

  async onModuleDestroy(): Promise<void> {
    await this.flush();
    // The Redis client is shared: AnalyticsRedisService closes it afterwards.
    await this.queue?.close().catch(() => undefined);
    this.queue = null;
  }
}
