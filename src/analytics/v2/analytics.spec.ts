import { ConfigService } from '@nestjs/config';

import { AnalyticsConfig } from './analytics.config';
import { AnalyticsDbService } from './analytics-db.service';
import { AnalyticsRedisService } from './analytics-redis.service';

function configWith(analytics: AnalyticsConfig): ConfigService {
  return new ConfigService({ analytics });
}

const OFF: AnalyticsConfig = {
  v2Enabled: false,
  redisUrl: '',
  databaseUrl: '',
};
// Port 1 on localhost: nothing listens, the connection is refused at once.
const UNREACHABLE: AnalyticsConfig = {
  v2Enabled: true,
  redisUrl: 'redis://:x@127.0.0.1:1',
  databaseUrl: 'postgresql://u:p@127.0.0.1:1/analytics',
};

describe('analytics V2 connections, switch off', () => {
  it('makes no Redis client and no pool', async () => {
    const redis = new AnalyticsRedisService(configWith(OFF));
    const db = new AnalyticsDbService(configWith(OFF));
    await redis.onModuleInit();
    await db.onModuleInit();
    expect(redis.client).toBeNull();
    expect(db.pool).toBeNull();
    await expect(redis.ping()).resolves.toBe(false);
    await expect(db.ping()).resolves.toBe(false);
    await redis.onApplicationShutdown();
    await db.onApplicationShutdown();
  });
});

describe('analytics V2 connections, servers down', () => {
  let redis: AnalyticsRedisService;
  let db: AnalyticsDbService;

  afterEach(async () => {
    await redis?.onApplicationShutdown();
    await db?.onApplicationShutdown();
  });

  it('starts without throwing and ping answers false quickly', async () => {
    redis = new AnalyticsRedisService(configWith(UNREACHABLE));
    db = new AnalyticsDbService(configWith(UNREACHABLE));
    const initStarted = Date.now();
    await expect(redis.onModuleInit()).resolves.toBeUndefined();
    // Start-up does not wait for Redis.
    expect(Date.now() - initStarted).toBeLessThan(100);
    await expect(db.onModuleInit()).resolves.toBeUndefined();

    const started = Date.now();
    await expect(redis.ping()).resolves.toBe(false);
    await expect(db.ping()).resolves.toBe(false);
    expect(Date.now() - started).toBeLessThan(2_500);
  });
});

/**
 * Against the local `analytics-redis` / `analytics-db` from Norse/compose.yaml:
 *   ANALYTICS_V2_IT=true npx jest src/analytics/v2
 * URLs default to the compose values; override with ANALYTICS_REDIS_URL /
 * ANALYTICS_DATABASE_URL.
 */
const it_ = process.env.ANALYTICS_V2_IT === 'true' ? describe : describe.skip;

it_('analytics V2 connections, local compose (integration)', () => {
  const local: AnalyticsConfig = {
    v2Enabled: true,
    redisUrl:
      process.env.ANALYTICS_REDIS_URL || 'redis://:analytics@localhost:6380',
    databaseUrl:
      process.env.ANALYTICS_DATABASE_URL ||
      'postgresql://analytics_admin:analytics@localhost:5433/analytics',
  };
  const redis = new AnalyticsRedisService(configWith(local));
  const db = new AnalyticsDbService(configWith(local));

  beforeAll(async () => {
    await redis.onModuleInit();
    await db.onModuleInit();
    // The client connects in the background; wait until it is ready.
    const deadline = Date.now() + 5_000;
    while (!redis.client?.isReady && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });

  afterAll(async () => {
    await redis.onApplicationShutdown();
    await db.onApplicationShutdown();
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

  it('queries the analytics database', async () => {
    await expect(db.ping()).resolves.toBe(true);
    const { rows } = await db.pool!.query<{ db: string; usr: string }>(
      'SELECT current_database() AS db, current_user AS usr',
    );
    expect(rows[0].db).toBe('analytics');
    expect(rows[0].usr).toBe(new URL(local.databaseUrl).username);
  });
});
