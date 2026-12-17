import { ConfigService } from '@nestjs/config';

import { AnalyticsConfig } from './analytics.config';
import { AnalyticsRedisService } from './analytics-redis.service';

function configWith(analytics: AnalyticsConfig): ConfigService {
  return new ConfigService({ analytics });
}

const OFF: AnalyticsConfig = {
  v2Enabled: false,
  redisUrl: '',
};
// Port 1 on localhost: nothing listens, the connection is refused at once.
const UNREACHABLE: AnalyticsConfig = {
  v2Enabled: true,
  redisUrl: 'redis://:x@127.0.0.1:1',
};

describe('analytics V2 connections, switch off', () => {
  it('makes no Redis client', async () => {
    const redis = new AnalyticsRedisService(configWith(OFF));
    await redis.onModuleInit();
    expect(redis.client).toBeNull();
    await expect(redis.ping()).resolves.toBe(false);
    await redis.onApplicationShutdown();
  });
});

describe('analytics V2 connections, servers down', () => {
  let redis: AnalyticsRedisService;

  afterEach(async () => {
    await redis?.onApplicationShutdown();
  });

  it('starts without throwing and ping answers false quickly', async () => {
    redis = new AnalyticsRedisService(configWith(UNREACHABLE));
    const initStarted = Date.now();
    await expect(redis.onModuleInit()).resolves.toBeUndefined();
    // Start-up does not wait for Redis.
    expect(Date.now() - initStarted).toBeLessThan(100);

    const started = Date.now();
    await expect(redis.ping()).resolves.toBe(false);
    expect(Date.now() - started).toBeLessThan(2_500);
  });
});

/**
 * Against the local `analytics-redis` from compose.yaml (`docker compose up -d`):
 *   ANALYTICS_V2_IT=true npx jest src/analytics/v2
 * The URL defaults to the compose value; override with ANALYTICS_REDIS_URL.
 */
const it_ = process.env.ANALYTICS_V2_IT === 'true' ? describe : describe.skip;

it_('analytics V2 connections, local compose (integration)', () => {
  const local: AnalyticsConfig = {
    v2Enabled: true,
    redisUrl:
      process.env.ANALYTICS_REDIS_URL || 'redis://:analytics@localhost:6380',
  };
  const redis = new AnalyticsRedisService(configWith(local));

  beforeAll(async () => {
    await redis.onModuleInit();
    // The client connects in the background; wait until it is ready.
    const deadline = Date.now() + 5_000;
    while (!redis.client?.isReady && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });

  afterAll(async () => {
    await redis.onApplicationShutdown();
  });

  it('pings analytics-redis', async () => {
    await expect(redis.ping()).resolves.toBe(true);
  });

  it('analytics-redis keeps jobs: noeviction and AOF on', async () => {
    const policy = await redis.client!.configGet('maxmemory-policy');
    const aof = await redis.client!.configGet('appendonly');
    expect(policy).toEqual({ 'maxmemory-policy': 'noeviction' });
    expect(aof).toEqual({ appendonly: 'yes' });
  });

  it('writes and reads a key on analytics-redis', async () => {
    const key = `norse-api:connection-test:${Date.now()}`;
    await redis.client!.set(key, 'ok', {
      expiration: { type: 'EX', value: 10 },
    });
    await expect(redis.client!.get(key)).resolves.toBe('ok');
    await redis.client!.del(key);
  });
});
