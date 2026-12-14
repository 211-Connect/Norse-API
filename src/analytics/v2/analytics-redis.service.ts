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
 * - Start-up does not wait for Redis: the client connects and reconnects in
 *   the background (`connect()` only settles once connected).
 * - With `ANALYTICS_V2_ENABLED` off, or no `ANALYTICS_REDIS_URL`, no client is
 *   made and `client` is null.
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
    if (!redisUrl) {
      this.logger.warn(
        'ANALYTICS_V2_ENABLED is on but ANALYTICS_REDIS_URL is empty: analytics events are dropped',
      );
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

    // Not awaited: with Redis down connect() never settles and would block
    // start-up. The catch keeps a failed connect from going unhandled.
    this.redis.connect().catch(() => undefined);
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
