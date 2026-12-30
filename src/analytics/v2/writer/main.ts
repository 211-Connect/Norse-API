/**
 * The analytics writer: a process of its own, apart from the API. It takes event batches off
 * the BullMQ queue and stores them in the analytics database (README.md next to this file).
 */
import { createServer } from 'node:http';
import { createNodeRedisClient, MetricsTime, Queue, Worker } from 'bullmq';
import { Pool } from 'pg';
import { createClient } from 'redis';
import { log } from './log';
import * as metrics from './metrics';
import { migrate } from './migrate';
import { errorMessage, retryDelayMs, Writer } from './writer';

/** Same name as ANALYTICS_EVENTS_QUEUE in the API's queue service; not imported from there, so the writer does not load Nest. */
export const EVENTS_QUEUE = 'analytics-events';
const DEFAULT_PORT = 9464;

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    log.error(`${name} is not set`);
    process.exit(1);
  }
  return value;
}

async function main(): Promise<void> {
  const redisUrl = required('ANALYTICS_REDIS_URL');
  const databaseUrl = required('ANALYTICS_WRITER_DATABASE_URL');
  const port = Number(process.env.ANALYTICS_WRITER_PORT || DEFAULT_PORT);

  await migrate();

  // One connection: one job at a time. Timeouts turn a hang into an error, and the job is
  // tried again. One try takes at most about 80 s (README, Deployment).
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 1,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 30_000,
    query_timeout: 35_000,
    idle_in_transaction_session_timeout: 60_000,
    keepAlive: true,
  });
  pool.on('error', (error) => log.error(`database pool: ${error.message}`));

  const redis = createClient({ url: redisUrl });
  redis.on('error', (error) => log.error(`redis: ${String(error)}`));
  await redis.connect();
  const connection = createNodeRedisClient(redis);
  const queue = new Queue(EVENTS_QUEUE, { connection });
  queue.on('error', (error) => log.error(`queue: ${error.message}`));

  const writer = new Writer(pool);
  // One job at a time: tables are written in a fixed order, so the aggregate triggers
  // cannot deadlock (analytics-db/README.md).
  const worker = new Worker(EVENTS_QUEUE, (job) => writer.process(job), {
    connection,
    concurrency: 1,
    settings: { backoffStrategy: retryDelayMs },
    // A job killed mid-way (SIGKILL) is given back when found stalled. Storing it again is
    // safe, so allow it often before BullMQ moves the job to failed.
    maxStalledCount: 10,
    // Completed and failed counts for bullmq_job_*_total on /metrics.
    metrics: { maxDataPoints: MetricsTime.ONE_WEEK },
  });
  worker.on('error', (error) => log.error(`worker: ${error.message}`));
  worker.on('failed', (job, error) =>
    log.error(
      `job ${job?.id} failed (try ${job?.attemptsMade}): ${errorMessage(error)}`,
    ),
  );

  const server = createServer((req, res) => {
    void (async () => {
      if (req.url === '/healthz') {
        const up = worker.isRunning() && !worker.closing;
        res.writeHead(up ? 200 : 503).end(up ? 'ok\n' : 'stopped\n');
      } else if (req.url === '/metrics') {
        // The writer's own metrics, then BullMQ's for the queue (bullmq_job_count by state).
        const parts = await Promise.all([
          metrics.registry.metrics(),
          queue.exportPrometheusMetrics(),
        ]);
        res
          .writeHead(200, { 'Content-Type': metrics.registry.contentType })
          .end(parts.map((part) => part.trimEnd()).join('\n') + '\n');
      } else {
        res.writeHead(404).end();
      }
    })().catch((error: unknown) => {
      log.error(`http ${req.url}: ${errorMessage(error)}`);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  server.on('error', (error) => {
    log.error(`http server on :${port}: ${error.message}`);
    process.exit(1);
  });
  server.listen(port);
  log.info(`writer started: queue ${EVENTS_QUEUE}, http :${port}`);

  const shutdown = async () => {
    log.info('stopping: finishing the current job');
    server.close();
    // The worker finishes the current try first.
    for (const close of [
      () => worker.close(),
      () => queue.close(),
      () => redis.quit(),
      () => pool.end(),
    ]) {
      await close().catch((error: unknown) =>
        log.error(`could not close cleanly: ${errorMessage(error)}`),
      );
    }
  };
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => void shutdown());
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    log.error(`writer failed to start: ${errorMessage(error)}`);
    process.exit(1);
  });
}
