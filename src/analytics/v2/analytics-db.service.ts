import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';

import { analyticsConfig } from './analytics.config';

export const ANALYTICS_DB_POOL_MAX = 5;
export const ANALYTICS_DB_CONNECT_TIMEOUT_MS = 2_000;
export const ANALYTICS_DB_QUERY_TIMEOUT_MS = 5_000;

/**
 * Connection pool to the analytics PostgreSQL database (P025), separate from
 * MongoDB and from Payload's database.
 *
 * - The app starts when the database is down; the start-up check only logs.
 * - With `ANALYTICS_V2_ENABLED` off no pool is made and `pool` is null.
 */
@Injectable()
export class AnalyticsDbService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(AnalyticsDbService.name);
  private db: Pool | null = null;

  constructor(private readonly config: ConfigService) {}

  get pool(): Pool | null {
    return this.db;
  }

  async onModuleInit(): Promise<void> {
    const { v2Enabled, databaseUrl } = analyticsConfig(this.config);
    if (!v2Enabled) {
      return;
    }
    this.db = new Pool({
      connectionString: databaseUrl,
      max: ANALYTICS_DB_POOL_MAX,
      connectionTimeoutMillis: ANALYTICS_DB_CONNECT_TIMEOUT_MS,
      query_timeout: ANALYTICS_DB_QUERY_TIMEOUT_MS,
      idleTimeoutMillis: 30_000,
      application_name: 'norse-api',
    });
    // An idle client that loses its connection emits on the pool; without a
    // listener that error would crash the process.
    this.db.on('error', (err) =>
      this.logger.warn(`analytics-db idle client error: ${err.message}`),
    );
    if (await this.ping()) {
      this.logger.log('analytics-db ready');
    } else {
      this.logger.error('analytics-db not reachable at start');
    }
  }

  /** `SELECT 1`; false when disabled or not reachable. Never throws. */
  async ping(): Promise<boolean> {
    if (!this.db) {
      return false;
    }
    try {
      const { rows } = await this.db.query<{ ok: number }>('SELECT 1 AS ok');
      return rows[0]?.ok === 1;
    } catch (err) {
      this.logger.warn(`analytics-db ping failed: ${(err as Error).message}`);
      return false;
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (!this.db) {
      return;
    }
    const db = this.db;
    this.db = null;
    await db.end();
  }
}
