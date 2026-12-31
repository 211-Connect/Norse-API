import { spawn } from 'node:child_process';
import { log } from './log';

/**
 * Runs the pending migrations of the analytics database (analytics-db/migrations) with dbmate,
 * before the writer takes a job. Only when ANALYTICS_MIGRATOR_DATABASE_URL is set: without it a
 * person runs them. Throws when they fail, so the writer does not start and the events wait in
 * the queue. dbmate and the migrations are in the Norse-API image (Dockerfile).
 */
export async function migrate(): Promise<void> {
  const url = process.env.ANALYTICS_MIGRATOR_DATABASE_URL?.trim();
  if (!url) {
    log.warn('migrations skipped: ANALYTICS_MIGRATOR_DATABASE_URL is not set');
    return;
  }
  await new Promise<void>((resolve, reject) => {
    // --migration-lock: a second writer starting during a rollout waits for the first.
    const dbmate = spawn('dbmate', ['--wait', '--migration-lock', 'migrate'], {
      stdio: 'inherit',
      env: {
        ...process.env,
        DATABASE_URL: url,
        DBMATE_MIGRATIONS_DIR: 'analytics-db/migrations',
        DBMATE_NO_DUMP_SCHEMA: 'true',
      },
    });
    dbmate.on('error', reject);
    dbmate.on('exit', (code, signal) =>
      code === 0
        ? resolve()
        : reject(new Error(`migrations failed: dbmate ${signal ?? code}`)),
    );
  });
  log.info('migrations are up to date');
}
