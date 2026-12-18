/**
 * Against the local analytics Redis and database (compose.yaml, migrated with dbmate):
 *   ANALYTICS_WRITER_IT=true npx jest src/analytics/v2/writer/writer.integration
 * Each test uses a new tenant and deletes its rows at the end.
 */
import { createNodeRedisClient, Queue, QueueEvents, Worker } from 'bullmq';
import { Client, Pool } from 'pg';
import { createClient } from 'redis';
import { DEAD_QUEUE } from '../main';
import { batch, uuid7 } from '../testing/events';
import { Writer } from '../writer';

const IT = process.env.ANALYTICS_WRITER_IT === 'true';
const REDIS_URL =
  process.env.ANALYTICS_REDIS_URL ?? 'redis://:analytics@localhost:6380';
const WRITER_URL =
  process.env.ANALYTICS_WRITER_DATABASE_URL ??
  'postgresql://analytics_writer:analytics@localhost:5433/analytics';
const ADMIN_URL =
  process.env.ANALYTICS_WRITER_IT_ADMIN_URL ??
  'postgresql://analytics_admin:analytics@localhost:5433/analytics';

const TABLES = [
  'search_event_needs',
  'search_events',
  'resource_fetch_events',
  'search_daily',
  'search_daily_sessions',
  'search_daily_queries',
  'search_daily_places',
  'search_daily_needs',
  'search_daily_urgency',
  'resource_daily_fetches',
];
const DAILY = TABLES.filter((t) => t.includes('daily'));

(IT ? describe : describe.skip)('Writer against Redis and PostgreSQL', () => {
  let admin: Client;
  let pool: Pool;
  let redis: ReturnType<typeof createClient>;
  let deadQueue: Queue;
  const tenants: string[] = [];
  const deadIds: string[] = [];

  const count = async (table: string, tenant: string) =>
    Number(
      (
        await admin.query(
          `SELECT count(*) FROM analytics.${table} WHERE tenant_id = $1`,
          [tenant],
        )
      ).rows[0].count,
    );
  const daily = async (tenant: string) => {
    const out: Record<string, unknown[]> = {};
    for (const t of DAILY) {
      out[t] = (
        await admin.query(
          `SELECT * FROM analytics.${t} WHERE tenant_id = $1 ORDER BY 1, 2, 3, 4`,
          [tenant],
        )
      ).rows;
    }
    return out;
  };
  const newBatch = () => {
    const b = batch();
    tenants.push(b.tenant);
    return b;
  };

  beforeAll(async () => {
    admin = new Client({ connectionString: ADMIN_URL });
    await admin.connect();
    pool = new Pool({ connectionString: WRITER_URL, max: 1 });
    redis = createClient({ url: REDIS_URL });
    await redis.connect();
    deadQueue = new Queue(DEAD_QUEUE, {
      connection: createNodeRedisClient(redis),
    });
    jest.spyOn(console, 'warn').mockImplementation();
    jest.spyOn(console, 'error').mockImplementation();
  });

  afterAll(async () => {
    for (const tenant of tenants) {
      for (const t of TABLES) {
        await admin.query(`DELETE FROM analytics.${t} WHERE tenant_id = $1`, [
          tenant,
        ]);
      }
    }
    for (const id of deadIds) await deadQueue.remove(id);
    await deadQueue.close();
    await redis.quit();
    await pool.end();
    await admin.end();
    jest.restoreAllMocks();
  });

  it('stores a batch once; a retry changes no aggregate', async () => {
    const b = newBatch();
    const writer = new Writer(pool, deadQueue, {
      rateLimit: () => Promise.resolve(),
    });

    expect(
      await writer.process({ id: 'it-1', data: { events: b.events } }),
    ).toEqual({
      inserted: 4,
      duplicates: 0,
      dead: 0,
    });
    expect(await count('search_events', b.tenant)).toBe(3);
    expect(await count('search_event_needs', b.tenant)).toBe(b.needs);
    expect(await count('resource_fetch_events', b.tenant)).toBe(1);
    const before = await daily(b.tenant);

    expect(
      await writer.process({ id: 'it-1', data: { events: b.events } }),
    ).toEqual({
      inserted: 0,
      duplicates: 4,
      dead: 0,
    });
    expect(await daily(b.tenant)).toEqual(before);
  });

  it('an event the database refuses goes to the dead-letter queue, the rest is stored', async () => {
    const b = newBatch();
    const oldCache = { ...b.events[2] };
    for (const key of [
      'query',
      'locale',
      'results',
      'resultCount',
      'apiVersion',
      'questions',
    ]) {
      delete oldCache[key];
    }
    oldCache.eventId = oldCache.searchId = uuid7();
    const jobId = `it-${uuid7()}`;
    deadIds.push(`${jobId}-0`);
    const writer = new Writer(pool, deadQueue, {
      rateLimit: () => Promise.resolve(),
    });

    const result = await writer.process({
      id: jobId,
      data: { events: [b.events[0], oldCache, b.events[3]] },
    });

    expect(result).toEqual({ inserted: 2, duplicates: 0, dead: 1 });
    const dead = await deadQueue.getJob(`${jobId}-0`);
    expect(dead?.data.reason).toMatch(/^database 23514: .*search_from_cache/);

    // A retry replaces the dead letter instead of adding another.
    const waiting = await deadQueue.getWaitingCount();
    await writer.process({
      id: jobId,
      data: { events: [b.events[0], oldCache, b.events[3]] },
    });
    expect(await deadQueue.getWaitingCount()).toBe(waiting);
  });

  it('an outage gives the job back to the queue without using an attempt', async () => {
    const b = newBatch();
    const name = `analytics-writer-it-${uuid7()}`;
    const connection = createNodeRedisClient(redis);
    const queue = new Queue(name, { connection });
    const events = new QueueEvents(name, { connection });
    // The first connect fails, as when the database is down.
    let down = true;
    const flaky = {
      connect: () => {
        if (!down) return pool.connect();
        down = false;
        return Promise.reject(new Error('connect ECONNREFUSED'));
      },
    } as unknown as Pool;
    const writer = new Writer(
      flaky,
      deadQueue,
      { rateLimit: (ms) => worker.rateLimit(ms) },
      200,
    );
    const worker = new Worker(name, (job) => writer.process(job), {
      connection,
      concurrency: 1,
    });
    try {
      await events.waitUntilReady();
      const job = await queue.add(
        'events',
        { events: b.events },
        { attempts: 1 },
      );
      expect(await job.waitUntilFinished(events, 10_000)).toEqual({
        inserted: 4,
        duplicates: 0,
        dead: 0,
      });
      // With one attempt allowed, the job is stored only if the outage did not use it;
      // BullMQ counts the try that completed.
      expect((await queue.getJob(job.id!))?.attemptsMade).toBe(1);
    } finally {
      await worker.close();
      await events.close();
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });

  it('takes jobs off the real queue', async () => {
    const b = newBatch();
    const name = `analytics-writer-it-${uuid7()}`;
    const connection = createNodeRedisClient(redis);
    const queue = new Queue(name, { connection });
    const events = new QueueEvents(name, { connection });
    const writer = new Writer(pool, deadQueue, {
      rateLimit: () => Promise.resolve(),
    });
    const worker = new Worker(name, (job) => writer.process(job), {
      connection,
      concurrency: 1,
    });
    try {
      await events.waitUntilReady();
      const job = await queue.add('events', { events: b.events });
      expect(await job.waitUntilFinished(events, 10_000)).toEqual({
        inserted: 4,
        duplicates: 0,
        dead: 0,
      });
      expect(await count('search_events', b.tenant)).toBe(3);
    } finally {
      await worker.close();
      await events.close();
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });
});
