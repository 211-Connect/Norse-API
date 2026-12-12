/**
 * Live Value Provenance against real Snowflake and Mongo (read-only), skipped unless
 * NORSE_LIVE_LINEAGE=1. Loads the env file LINEAGE_LIVE_ENV_FILE names (default ./.env) and builds
 * only the lineage adapters. Runs the real cases of the shared lineage fixture against today's
 * data and reports each outcome next to the fixture's (captured 2026-12-11), since data moves.
 * Fails only when lineage is unavailable or a case errors. Never prints configuration.
 */
import { ConfigService } from '@nestjs/config';
import mongoose from 'mongoose';
import { config as loadEnv } from 'dotenv';
import configuration from 'src/common/config/configuration';
import {
  MongoLineageEvents,
  MongoSearchIds,
} from 'src/lineage/internal/mongo-lineage-sources';
import { evaluateCell } from 'src/lineage/internal/provenance-evaluator';
import { SnowflakeLineageWarehouse } from 'src/lineage/internal/snowflake-lineage-warehouse';
import { fixtureCases } from 'src/lineage/internal/testing/fixture-sources';

const LIVE = process.env.NORSE_LIVE_LINEAGE === '1';
const describeLive = LIVE ? describe : describe.skip;

describeLive('lineage, live (read-only)', () => {
  jest.setTimeout(300_000);
  let connection: mongoose.Connection;
  let warehouse: SnowflakeLineageWarehouse;

  beforeAll(async () => {
    loadEnv({
      path: process.env.LINEAGE_LIVE_ENV_FILE || '.env',
      quiet: true,
    } as never);
    const values = configuration();
    const config = new ConfigService(values);
    connection = await mongoose
      .createConnection(String(values.MONGODB_URI))
      .asPromise();
    warehouse = new SnowflakeLineageWarehouse(config);
    (globalThis as any).__lineage = {
      events: new MongoLineageEvents(connection, config),
      search: new MongoSearchIds(connection),
      warehouse,
    };
  });

  afterAll(async () => {
    await warehouse?.onModuleDestroy();
    await connection?.close();
  });

  it('answers every real fixture case without being unavailable', async () => {
    const sources = (globalThis as any).__lineage;
    const rows: string[] = [];
    const errors: string[] = [];
    for (const c of fixtureCases().filter((x) => x.data === 'real')) {
      try {
        const schema = await warehouse.writerSchema(c.request.resourceWriterId);
        if (!schema) {
          rows.push(`${c.id}: writer has no RESOURCE_WRITERS row`);
          continue;
        }
        const r = await evaluateCell(
          { key: c.id, ...c.request },
          schema.toUpperCase(),
          sources,
        );
        const e = r.eligibility;
        const got =
          'refusal' in e ? e.refusal.reason : `eligible ${e.target.column}`;
        const want =
          c.expected.eligibility === 'eligible'
            ? `eligible ${c.expected.target.column}`
            : c.expected.reason;
        const detail = 'refusal' in e ? ` (${e.refusal.detail})` : '';
        rows.push(
          `${got === want ? 'same   ' : 'CHANGED'} ${c.id}: fixture ${want} -> live ${got}${got === want ? '' : detail}`,
        );
      } catch (error) {
        errors.push(
          `${c.id}: ${(error as Error).constructor.name}: ${(error as Error).message}`,
        );
      }
    }
    console.log(['', ...rows, ...errors.map((e) => 'ERROR   ' + e)].join('\n'));
    expect(errors).toEqual([]);
  });
});
