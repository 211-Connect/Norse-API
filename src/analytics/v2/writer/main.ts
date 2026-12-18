import { createNodeRedisClient, MetricsTime, Queue, Worker } from 'bullmq';
import { createServer } from 'node:http';
import { Client, Pool } from 'pg';
import { createClient } from 'redis';
import * as metrics from './metrics';
import { log } from './log';
import { Writer } from './writer';

/**
 * The analytics writer: a process of its own, apart from the API. It takes event batches off
 * the BullMQ queue and stores them in the analytics database.
 *
 *   node --env-file=src/analytics/v2/writer/.env dist/analytics/v2/writer/main.js
 */
/** Kept equal to EVENTS_QUEUE; not imported, so the writer does not load the API's services. */
export const EVENTS_QUEUE = 'analytics-events';
export const DEAD_QUEUE = 'analytics-events-dead';
/** Dead letters older than this are removed, so Redis cannot fill up with them. */
export const DEAD_LETTERS_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
const HEALTH_CACHE_MS = 5_000;
const WATCH_EVERY_MS = 15_000;
const TRIM_PER_RUN = 1_000;

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    log.error(`${name} is not set`);
    process.exit(1);
  }
  return value;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(
        () => reject(new Error(`timed out after ${ms} ms`)),
        ms,
      ).unref(),
    ),
  ]);
}

async function main(): Promise<void> {
  const redisUrl = required('ANALYTICS_REDIS_URL');
  const databaseUrl = required('ANALYTICS_WRITER_DATABASE_URL');
  const port = Number(process.env.ANALYTICS_WRITER_PORT || 9464);

  // Timeouts turn a hung connection or a long lock wait into an error the writer retries.
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 1,
    connectionTimeoutMillis: 10_000,
    query_timeout: 60_000,
    statement_timeout: 30_000,
    idle_in_transaction_session_timeout: 60_000,
    keepAlive: true,
  });
  pool.on('error', (error) => log.error(`database pool: ${error.message}`));

  const redis = createClient({ url: redisUrl });
  redis.on('error', (error) => log.error(`redis: ${String(error)}`));
  await redis.connect();
  const connection = createNodeRedisClient(redis);
  connection.on('error', () => undefined);

  const eventsQueue = new Queue(EVENTS_QUEUE, { connection });
  const deadQueue = new Queue(DEAD_QUEUE, { connection });
  eventsQueue.on('error', (error) => log.error(`queue: ${error.message}`));
  deadQueue.on('error', (error) =>
    log.error(`dead-letter queue: ${error.message}`),
  );

  // The limiter is BullMQ's: a failed try pauses the whole queue (see Writer.process).
  const writer = new Writer(pool, deadQueue, {
    rateLimit: (ms) => worker.rateLimit(ms),
  });
  // One job at a time: tables are written in a fixed order, so the aggregate triggers
  // cannot deadlock (analytics-db/README.md).
  const worker = new Worker(EVENTS_QUEUE, (job) => writer.process(job), {
    connection,
    concurrency: 1,
    // Completed and failed counts for bullmq_job_*_total on /metrics.
    metrics: { maxDataPoints: MetricsTime.ONE_WEEK },
  });
  worker.on('error', (error) => log.error(`worker: ${error.message}`));

  let lastCheck = { at: 0, ok: false };
  let running: Promise<boolean> | null = null;
  async function healthy(): Promise<boolean> {
    // Checked at most every few seconds, one check at a time: each opens a database connection.
    if (Date.now() - lastCheck.at > HEALTH_CACHE_MS) {
      running ??= check().finally(() => (running = null));
      lastCheck = { ok: await running, at: Date.now() };
    }
    return lastCheck.ok;
  }
  async function check(): Promise<boolean> {
    if (!worker.isRunning() || worker.closing) {
      log.error('health check failed: the worker loop is not running');
      return false;
    }
    // Its own connection: the pool's only one is busy while a job waits on a lock.
    const probe = new Client({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 2_000,
    });
    probe.on('error', () => undefined);
    try {
      await withTimeout(redis.ping(), 2_000);
      await probe.connect();
      await withTimeout(probe.query('SELECT 1'), 2_000);
      return true;
    } catch (error) {
      log.error(`health check failed: ${String(error)}`);
      return false;
    } finally {
      await probe.end().catch(() => undefined);
    }
  }

  const server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    const send = (status: number, type: string, body: string) => {
      res.writeHead(status, { 'Content-Type': type });
      res.end(body);
    };
    if (path === '/metrics') {
      // The writer's own metrics, then BullMQ's for the events queue (bullmq_job_count by state).
      Promise.all([
        metrics.registry.metrics(),
        eventsQueue.exportPrometheusMetrics(),
      ])
        .then((parts) =>
          send(200, metrics.registry.contentType, parts.join('\n')),
        )
        .catch(() => send(500, 'text/plain', 'error'));
    } else if (path === '/healthz') {
      void healthy().then((ok) =>
        send(ok ? 200 : 503, 'text/plain', ok ? 'ok' : 'unhealthy'),
      );
    } else {
      send(404, 'text/plain', 'not found');
    }
  });
  server.requestTimeout = 5_000;
  server.on('error', (error) => {
    log.error(`http server on :${port}: ${error.message}`);
    process.exit(1);
  });
  server.listen(port);

  const watch = setInterval(
    () => void watchQueues(eventsQueue, deadQueue),
    WATCH_EVERY_MS,
  );
  void watchQueues(eventsQueue, deadQueue);
  log.info(`writer started: queue ${EVENTS_QUEUE}, http :${port}`);

  const stop = async () => {
    log.info('stopping: finishing the current job');
    clearInterval(watch);
    server.close();
    for (const close of [
      () => worker.close(),
      () => eventsQueue.close(),
      () => deadQueue.close(),
      () => redis.quit(),
      () => pool.end(),
    ]) {
      await close().catch((error: unknown) =>
        log.error(`could not close cleanly: ${String(error)}`),
      );
    }
  };
  const stopOnce = () =>
    void stop().catch((error: unknown) => {
      log.error(`stopping failed: ${String(error)}`);
      process.exit(1);
    });
  process.once('SIGTERM', stopOnce);
  process.once('SIGINT', stopOnce);
}

// Jobs not stored yet: waiting, being written, or delayed by BullMQ.
const PENDING = ['wait', 'active', 'delayed'] as const;

async function watchQueues(queue: Queue, deadQueue: Queue): Promise<void> {
  try {
    const removed = await deadQueue.clean(
      DEAD_LETTERS_KEPT_MS,
      TRIM_PER_RUN,
      'wait',
    );
    if (removed.length > 0) {
      log.warn(`removed ${removed.length} dead letters older than 30 days`);
    }
    metrics.deadLetters.set(await deadQueue.getWaitingCount());
    let oldest = Infinity;
    for (const state of PENDING) {
      const [job] = await queue.getJobs([state], 0, 0, true);
      if (job) oldest = Math.min(oldest, job.timestamp);
    }
    metrics.queueLag.set(
      oldest === Infinity ? 0 : Math.max(0, (Date.now() - oldest) / 1000),
    );
  } catch (error) {
    log.error(`could not read the queue lengths: ${String(error)}`);
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    log.error(`writer failed to start: ${String(error)}`);
    process.exit(1);
  });
}
