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
import { contractErrors } from '../../contract/contract-errors';
import { analyticsConfig } from '../analytics.config';
import { AnalyticsRedisService } from '../analytics-redis.service';

export const ANALYTICS_EVENTS_QUEUE = 'analytics-events';
export const ANALYTICS_EVENTS_JOB = 'events';
export const BATCH_MAX_EVENTS = 50;
export const BATCH_MAX_WAIT_MS = 1_000;
/** One contract warning per event name at most this often; the counter counts every one. */
export const INVALID_WARN_EVERY_MS = 60_000;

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
  private readonly invalidWarned = new Map<
    string,
    { at: number; suppressed: number }
  >();

  constructor(
    config: ConfigService,
    private readonly redis: AnalyticsRedisService,
    private readonly metrics: MetricsService,
  ) {
    this.enabled = analyticsConfig(config).v2Enabled;
  }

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

  /**
   * Queues `event` only if it passes `contractClass`: the writer does not check the contract.
   * One that breaks it is counted as invalid and logged with the failing fields. Returns
   * whether it was queued. Never throws.
   */
  enqueueIfValid(
    event: Record<string, unknown>,
    contractClass: new () => object,
  ): boolean {
    if (!this.enabled) return false;
    const errors = this.violations(event, contractClass);
    if (errors.length > 0) {
      this.metrics.recordAnalyticsEvents('invalid', 1);
      this.warnInvalid(String(event.event), errors);
      return false;
    }
    this.enqueue(event);
    return true;
  }

  private violations(
    event: Record<string, unknown>,
    contractClass: new () => object,
  ): string[] {
    try {
      return contractErrors(contractClass, event);
    } catch (error) {
      return [`could not be checked: ${String(error)}`];
    }
  }

  /** A producer that breaks the contract does so for every event: warn once a minute. */
  private warnInvalid(name: string, errors: string[]): void {
    const now = Date.now();
    const last = this.invalidWarned.get(name);
    if (last && now - last.at < INVALID_WARN_EVERY_MS) {
      last.suppressed++;
      return;
    }
    const more = last?.suppressed
      ? ` (${last.suppressed} more since the last warning)`
      : '';
    this.logger.warn(
      `[analytics-event] ${name} breaks the contract, not queued${more}: ${errors.join('; ')}`,
    );
    this.invalidWarned.set(name, { at: now, suppressed: 0 });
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
