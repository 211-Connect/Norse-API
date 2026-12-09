import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createClient, RedisClientType } from 'redis';

import { analyticsConfig } from './analytics.config';

/** Connect and command limits: a request must never wait on analytics. */
export const ANALYTICS_REDIS_CONNECT_TIMEOUT_MS = 2_000;
export const ANALYTICS_REDIS_COMMAND_TIMEOUT_MS = 1_000;

/**
 * Connection to `analytics-redis`, the Redis that holds only the BullMQ
 * `analytics-events` queue (P025). Not the cache Redis (`REDIS_URL`).
 *
 * - No offline queue: while Redis is down a command fails at once instead of
 *   waiting for the reconnect (ISS-2920).
 * - The app starts when Redis is down: start-up waits for the connection at
 *   most ANALYTICS_REDIS_CONNECT_TIMEOUT_MS, then the client keeps
 *   reconnecting in the background (`connect()` itself only settles once
 *   connected).
 * - With `ANALYTICS_V2_ENABLED` off no client is made and `client` is null.
 */
@Injectable()
export class AnalyticsRedisService
  implements OnModuleInit, OnApplicationShutdown
{
  private readonly logger = new Logger(AnalyticsRedisService.name);
  private redis: RedisClientType | null = null;

  constructor(private readonly config: ConfigService) {}

  get client(): RedisClientType | null {
    return this.redis;
  }

  async onModuleInit(): Promise<void> {
    const { v2Enabled, redisUrl } = analyticsConfig(this.config);
    if (!v2Enabled) {
      return;
    }
    this.redis = createClient({
      url: redisUrl,
      disableOfflineQueue: true,
      commandOptions: { timeout: ANALYTICS_REDIS_COMMAND_TIMEOUT_MS },
      socket: {
        connectTimeout: ANALYTICS_REDIS_CONNECT_TIMEOUT_MS,
        reconnectStrategy: (retries) => Math.min(retries * 200, 5_000),
      },
    });
    // Without a listener an error event would crash the process.
    this.redis.on('error', (err: Error) =>
      this.logger.warn(`analytics-redis error: ${err.message}`),
    );
    this.redis.on('ready', () => this.logger.log('analytics-redis ready'));

    const connected = this.redis.connect().then(
      () => true,
      () => false,
    );
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<false>((resolve) => {
      timer = setTimeout(
        () => resolve(false),
        ANALYTICS_REDIS_CONNECT_TIMEOUT_MS,
      );
    });
    const ready = await Promise.race([connected, timedOut]);
    clearTimeout(timer);
    if (!ready) {
      this.logger.error(
        'analytics-redis not reachable at start; reconnecting in the background',
      );
    }
  }

  /** `PING`; false when disabled or not reachable. Never throws. */
  async ping(): Promise<boolean> {
    if (!this.redis) {
      return false;
    }
    try {
      return (await this.redis.ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (!this.redis) {
      return;
    }
    const redis = this.redis;
    this.redis = null;
    try {
      await redis.close();
    } catch {
      redis.destroy();
    }
  }
}
