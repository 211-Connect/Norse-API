/**
 * Against the local analytics Redis and database; how to run them is in the README (Tests).
 * Each test uses a new tenant and its own queue, and deletes what it wrote.
 */
import {
  createNodeRedisClient,
  Queue,
  QueueEvents,
  UnrecoverableError,
  Worker,
} from 'bullmq';
import { Client, Pool } from 'pg';
import { createClient } from 'redis';
import { randomUUID } from 'node:crypto';
import { contractClassFor } from '../../../contract/contract-class';
import { contractErrors } from '../../../contract/contract-errors';
import { FIXTURES } from '../../../contract/testing/contract-fixtures';
import { sampleBatch, uuid7 } from '../testing/events';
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

const EVENT_TABLES = [
  'search_event_needs',
  'search_events',
  'resource_fetch_events',
  'resource_interaction_events',
  'ui_events',
  'search_step_events',
  'visit_links',
];
const DAILY_TABLES = [
  'search_daily',
  'search_daily_sessions',
  'search_daily_queries',
  'search_daily_places',
  'search_daily_needs',
  'search_daily_urgency',
  'resource_daily_fetches',
];
/** The sample batch, stored for the first time: four events, all new. */
const ALL_NEW = { inserted: 4, duplicates: 0 };
/**
 * Fixtures that pass their contract class but that the database refuses. Each is a gap
 * between the contract and the schema; close it in the contract, then remove it here.
 */
const REFUSED_BY_DATABASE: Record<string, string> = {
  // search_from_cache needs the fields of the search shown, which the contract leaves optional.
  'search.norse-cache': 'ISS-3068',
};

(IT ? describe : describe.skip)('Writer against Redis and PostgreSQL', () => {
  let admin: Client;
  let pool: Pool;
  let redis: ReturnType<typeof createClient>;
  const tenants: string[] = [];

  const count = async (table: string, tenant: string) => {
    const { rows } = await admin.query(
      `SELECT count(*) FROM analytics.${table} WHERE tenant_id = $1`,
      [tenant],
    );
    return Number(rows[0].count);
  };
  const dailyRows = async (tenant: string) => {
    const byTable: Record<string, unknown[]> = {};
    for (const table of DAILY_TABLES) {
      const { rows } = await admin.query(
        `SELECT * FROM analytics.${table} WHERE tenant_id = $1 ORDER BY 1, 2, 3, 4`,
        [tenant],
      );
      byTable[table] = rows;
    }
    return byTable;
  };
  const newTenantBatch = () => {
    const sample = sampleBatch();
    tenants.push(sample.tenant);
    return sample;
  };

  /** Runs `run` with a real queue and a worker on it, then removes both. */
  async function withWorker(
    writer: Writer,
    run: (queue: Queue, events: QueueEvents) => Promise<void>,
  ): Promise<void> {
    const name = `analytics-writer-it-${uuid7()}`;
    const connection = createNodeRedisClient(redis);
    const queue = new Queue(name, { connection });
    const events = new QueueEvents(name, { connection });
    const worker = new Worker(name, (job) => writer.process(job), {
      connection,
      concurrency: 1,
      settings: { backoffStrategy: () => 100 },
    });
    try {
      await events.waitUntilReady();
      await run(queue, events);
    } finally {
      await worker.close();
      await events.close();
      await queue.obliterate({ force: true });
      await queue.close();
    }
  }

  beforeAll(async () => {
    admin = new Client({ connectionString: ADMIN_URL });
    await admin.connect();
    pool = new Pool({ connectionString: WRITER_URL, max: 1 });
    redis = createClient({ url: REDIS_URL });
    await redis.connect();
    jest.spyOn(console, 'error').mockImplementation();
  });

  afterAll(async () => {
    for (const tenant of tenants) {
      for (const table of [...EVENT_TABLES, ...DAILY_TABLES]) {
        await admin.query(
          `DELETE FROM analytics.${table} WHERE tenant_id = $1`,
          [tenant],
        );
      }
    }
    await redis.quit();
    await pool.end();
    await admin.end();
    jest.restoreAllMocks();
  });

  it('stores a batch once; a retry changes no aggregate', async () => {
    const sample = newTenantBatch();
    const writer = new Writer(pool);
    const job = { id: 'it-1', data: { events: sample.events } };

    expect(await writer.process(job)).toEqual(ALL_NEW);
    expect(await count('search_events', sample.tenant)).toBe(3);
    expect(await count('search_event_needs', sample.tenant)).toBe(
      sample.needCount,
    );
    expect(await count('resource_fetch_events', sample.tenant)).toBe(1);
    const before = await dailyRows(sample.tenant);

    expect(await writer.process(job)).toEqual({ inserted: 0, duplicates: 4 });
    expect(await dailyRows(sample.tenant)).toEqual(before);
  });

  it('a job with an event the database refuses fails, nothing of it is stored', async () => {
    const sample = newTenantBatch();
    // A cache hit without the fields Norse adds since ISS-3068: the database refuses it.
    const oldCacheHit = { ...sample.events[2] };
    for (const key of [
      'query',
      'locale',
      'results',
      'resultCount',
      'apiVersion',
      'questions',
    ]) {
      delete oldCacheHit[key];
    }
    oldCacheHit.eventId = oldCacheHit.searchId = uuid7();
    const job = {
      id: 'it-2',
      data: { events: [sample.events[0], oldCacheHit] },
    };

    const error = await new Writer(pool).process(job).catch((e) => e);

    expect(error).toBeInstanceOf(UnrecoverableError);
    expect(error.message).toMatch(
      /^events refused: database 23514: .*search_from_cache/,
    );
    expect(await count('search_events', sample.tenant)).toBe(0);
  });

  describe('the contract and the schema agree', () => {
    for (const [name, payload] of Object.entries(FIXTURES)) {
      it(`${name}: passes its contract class and is stored`, async () => {
        // A new tenant and event id; the id also replaces where the fixture repeats it.
        const tenant = randomUUID();
        tenants.push(tenant);
        const eventId = uuid7();
        const event = Object.fromEntries(
          Object.entries(payload).map(([key, value]) => [
            key,
            value === payload.eventId ? eventId : value,
          ]),
        );
        event.tenantId = tenant;

        expect(contractErrors(contractClassFor(event)!, event)).toEqual([]);
        const stored = new Writer(pool).process({
          id: `it-${name}`,
          data: { events: [event] },
        });
        if (name in REFUSED_BY_DATABASE) {
          await expect(stored).rejects.toBeInstanceOf(UnrecoverableError);
        } else {
          expect(await stored).toEqual({ inserted: 1, duplicates: 0 });
        }
      });
    }
  });

  it('an outage is retried with backoff until the job is stored', async () => {
    const sample = newTenantBatch();
    // The first connect fails, as when the database is down.
    let down = true;
    const flakyPool = {
      connect: () => {
        if (!down) return pool.connect();
        down = false;
        return Promise.reject(new Error('connect ECONNREFUSED'));
      },
    } as unknown as Pool;

    await withWorker(new Writer(flakyPool), async (queue, events) => {
      const job = await queue.add(
        'events',
        { events: sample.events },
        { attempts: 2, backoff: { type: 'analytics-writer' } },
      );
      expect(await job.waitUntilFinished(events, 10_000)).toEqual(ALL_NEW);
      expect((await queue.getJob(job.id!))?.attemptsMade).toBe(2);
    });
  });
});
