import { createPrivateKey } from 'crypto';
import { tmpdir } from 'os';
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type * as Snowflake from 'snowflake-sdk';
import { fqn, identifier, parseFqn } from './identifiers';
import {
  LineageUnavailableError,
  LineageWarehouse,
  RowLineage,
  WarehouseRow,
} from './lineage.ports';

/** The lineage reader's Snowflake settings (env: SNOWFLAKE_*; see docs/internal-lineage.md). */
export interface LineageSnowflakeConfig {
  account: string;
  username: string;
  privateKey: string;
  privateKeyPassphrase: string;
  password: string;
  role: string;
  warehouse: string;
}

interface Result {
  rows: Record<string, unknown>[];
  types: Record<string, string>;
}

/** Types fetched as strings (fetchAsString: Number, Date); the driver writes their NULL as "NULL". */
const FETCHED_AS_STRING =
  /^(FIXED|REAL|NUMBER|DECIMAL|FLOAT|INTEGER|DATE|TIME|TIMESTAMP(_NTZ|_LTZ|_TZ)?)$/;

/**
 * A driver row as a WarehouseRow. With fetchAsString the driver returns a NULL number or date
 * as the string "NULL" (found against live Snowflake, ISS-2997); it is null here. A TEXT value
 * "NULL" is text and is kept.
 */
export function typedRow(
  row: Record<string, unknown>,
  types: Record<string, string>,
): WarehouseRow {
  const out: WarehouseRow = {};
  for (const [column, value] of Object.entries(row)) {
    const name = column.toUpperCase();
    const type = types[name] ?? 'TEXT';
    out[name] = {
      type,
      value: value === 'NULL' && FETCHED_AS_STRING.test(type) ? null : value,
    };
  }
  return out;
}

/**
 * The most source rows one record's run can name. A Whatcom service names two (its Airtable
 * Resource and Service); the cap only keeps a malformed lineage table from returning thousands.
 */
const MAX_SOURCE_ROWS = 20;

/** Snowflake's "does not exist or not authorized" (SQL compilation error 002003). */
const NOT_VISIBLE = /does not exist or not authorized/i;

/**
 * SQL for each read. Every name is checked by identifiers.ts; values are always binds.
 * Exported for tests.
 */
export const LineageSql = {
  writerSchema: () =>
    'SELECT SOURCE_SCHEMA FROM SERVICENET.SERVICENET_AUTH.RESOURCE_WRITERS WHERE RESOURCE_WRITER_ID = ? LIMIT 1',
  stagingRow: (schema: string, table: string) =>
    `SELECT * FROM ${fqn('NORSE_STAGING', schema, table)} WHERE ID = ? LIMIT 1`,
  translationRow: (schema: string, table: string, parentColumn: string) =>
    `SELECT * FROM ${fqn('NORSE_STAGING', schema, table)} WHERE ${identifier(parentColumn)} = ? AND LOCALE = ? LIMIT 1`,
  rowLineage: (schema: string) =>
    // Every row of the record's newest run: a record built from several source rows has one each.
    `SELECT SOURCE_TABLE_ID, SOURCE_RECORD_ID, DAGSTER_RUN_ID FROM ${fqn('NORSE_ELT', schema, 'PROV_RECORD_LINEAGE')} WHERE HSDS_RECORD_ID = ? QUALIFY EQUAL_NULL(DAGSTER_RUN_ID, FIRST_VALUE(DAGSTER_RUN_ID) OVER (ORDER BY CREATED_AT DESC)) ORDER BY CREATED_AT DESC LIMIT ${MAX_SOURCE_ROWS}`,
  latestRun: (schema: string) =>
    `SELECT DAGSTER_RUN_ID FROM ${fqn('NORSE_ELT', schema, 'PROV_RECORD_LINEAGE')} ORDER BY CREATED_AT DESC LIMIT 1`,
  eltSchemaVisible: () =>
    'SELECT COUNT(*) AS N FROM NORSE_ELT.INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME = ?',
  describe: (sourceFqn: string) => `DESCRIBE TABLE ${sourceTable(sourceFqn)}`,
  sourceRow: (
    sourceFqn: string,
    keyColumn: string,
    columns: readonly string[],
  ) =>
    `SELECT ${columns.map(identifier).join(', ')} FROM ${sourceTable(sourceFqn)} WHERE ${identifier(keyColumn)} = ? LIMIT 1`,
};

function sourceTable(sourceFqn: string): string {
  const { database, schema, table } = parseFqn(sourceFqn);
  return `${database}.${schema}.${table}`;
}

/**
 * snowflake-sdk, loaded on the first lineage read. Loading it starts cloud platform detection
 * (calls to AWS, GCP and Azure metadata endpoints) unless SNOWFLAKE_DISABLE_PLATFORM_DETECTION is
 * set, so it is set first, and the driver stays out of startup.
 */
function loadSnowflake(): typeof Snowflake {
  process.env.SNOWFLAKE_DISABLE_PLATFORM_DETECTION ??= 'true';
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('snowflake-sdk') as typeof Snowflake;
}

/** A PEM, a base64 PEM, or a base64 DER (pkcs8) key, as an unencrypted PEM. */
export function privateKeyPem(raw: string, passphrase: string): string {
  const text = raw.includes('-----BEGIN')
    ? raw.replace(/\\n/g, '\n')
    : Buffer.from(raw, 'base64');
  const isPem =
    typeof text === 'string' || text.toString('utf8').includes('-----BEGIN');
  const key = createPrivateKey({
    key: isPem ? text.toString() : (text as Buffer),
    format: isPem ? 'pem' : 'der',
    type: isPem ? undefined : 'pkcs8',
    passphrase: passphrase || undefined,
  });
  return key.export({ format: 'pem', type: 'pkcs8' }).toString();
}

/**
 * The lineage reads on Snowflake, through snowflake-sdk 3.4.1 (ISS-2994): a pool of 0 to
 * LINEAGE_SNOWFLAKE_SLOTS (default 4) connections, opened on the first read and never in the health check; JSON columns parsed
 * with plain JSON.parse (the driver's default would run invalid JSON as JavaScript); driver
 * logs in the temp directory (the pod's filesystem is read-only). Any read that fails, or a
 * table the role cannot see, is LineageUnavailableError: a 503, never a refusal.
 */
@Injectable()
export class SnowflakeLineageWarehouse
  implements LineageWarehouse, OnModuleDestroy
{
  private readonly logger = new Logger(SnowflakeLineageWarehouse.name);
  private pool?: ReturnType<typeof Snowflake.createPool>;
  private readonly prepared = new WeakSet<object>();

  constructor(private readonly config: ConfigService) {}

  private connect() {
    if (this.pool) return this.pool;
    const c = this.config.get<LineageSnowflakeConfig>('lineage.snowflake');
    if (!c?.account || !c.username || (!c.privateKey && !c.password)) {
      throw new LineageUnavailableError(
        'lineage reader: Snowflake is not configured',
      );
    }
    const snowflake = loadSnowflake();
    snowflake.configure({
      logLevel: 'ERROR',
      logFilePath: tmpdir(),
      additionalLogToConsole: false,
      jsonColumnVariantParser: (raw: string) => JSON.parse(raw),
    });
    this.pool = snowflake.createPool(
      {
        account: c.account,
        username: c.username,
        ...(c.privateKey
          ? {
              authenticator: 'SNOWFLAKE_JWT',
              privateKey: privateKeyPem(c.privateKey, c.privateKeyPassphrase),
            }
          : { password: c.password }),
        ...(c.role ? { role: c.role } : {}),
        ...(c.warehouse ? { warehouse: c.warehouse } : {}),
        application: 'norse-api-lineage',
      },
      {
        // One connection per lane slot (ISS-3000): the lanes decide who runs.
        max: this.config.get<number>('lineage.lanes.slots') ?? 4,
        min: 0,
        evictionRunIntervalMillis: 60_000,
        idleTimeoutMillis: 120_000,
      },
    );
    return this.pool;
  }

  async onModuleDestroy() {
    if (!this.pool) return;
    await this.pool
      .drain()
      .then(() => this.pool!.clear())
      .catch(() => undefined);
  }

  private execute(
    conn: Snowflake.Connection,
    sqlText: string,
    binds: string[],
  ): Promise<Result> {
    return new Promise((resolve, reject) => {
      conn.execute({
        sqlText,
        binds,
        fetchAsString: ['Number', 'Date'],
        complete: (err, stmt, rows) => {
          if (err) return reject(err);
          const types: Record<string, string> = {};
          for (const col of stmt.getColumns() ?? []) {
            types[col.getName().toUpperCase()] = col.getType().toUpperCase();
          }
          resolve({ rows: (rows ?? []) as Record<string, unknown>[], types });
        },
      });
    });
  }

  /** Raw read; Snowflake errors pass through so callers can tell a missing table apart. */
  private async raw(sql: string, binds: string[]): Promise<Result> {
    let pool: ReturnType<typeof Snowflake.createPool>;
    try {
      pool = this.connect();
    } catch (error) {
      throw error instanceof LineageUnavailableError
        ? error
        : new LineageUnavailableError(String(error));
    }
    return pool.use(async (conn) => {
      if (!this.prepared.has(conn)) {
        // Timestamps in one known text form (value-text.ts), and a statement cap.
        await this.execute(
          conn,
          "ALTER SESSION SET TIMESTAMP_NTZ_OUTPUT_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF9', TIMESTAMP_LTZ_OUTPUT_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF9', TIMESTAMP_TZ_OUTPUT_FORMAT = 'YYYY-MM-DD HH24:MI:SS.FF9', STATEMENT_TIMEOUT_IN_SECONDS = 30",
          [],
        );
        this.prepared.add(conn);
      }
      return this.execute(conn, sql, binds);
    });
  }

  private async read(sql: string, binds: string[]): Promise<Result> {
    try {
      return await this.raw(sql, binds);
    } catch (error) {
      throw this.unavailable(error);
    }
  }

  private unavailable(error: unknown): LineageUnavailableError {
    if (error instanceof LineageUnavailableError) return error;
    const message = error instanceof Error ? error.message : String(error);
    this.logger.warn(`lineage read failed: ${message}`);
    return new LineageUnavailableError(
      NOT_VISIBLE.test(message)
        ? 'a lineage table is not visible to the lineage role'
        : 'lineage read failed',
    );
  }

  private typed(result: Result, row: Record<string, unknown>): WarehouseRow {
    return typedRow(row, result.types);
  }

  async writerSchema(resourceWriterId: string): Promise<string | null> {
    const r = await this.read(LineageSql.writerSchema(), [resourceWriterId]);
    const schema = r.rows[0]?.SOURCE_SCHEMA;
    return typeof schema === 'string' && schema ? schema : null;
  }

  async stagingRow(
    schema: string,
    table: string,
    id: string,
  ): Promise<WarehouseRow | null> {
    const r = await this.read(LineageSql.stagingRow(schema, table), [id]);
    return r.rows[0] ? this.typed(r, r.rows[0]) : null;
  }

  async translationRow(
    schema: string,
    table: string,
    parentColumn: string,
    parentId: string,
    locale: string,
  ): Promise<WarehouseRow | null> {
    const r = await this.read(
      LineageSql.translationRow(schema, table, parentColumn),
      [parentId, locale],
    );
    return r.rows[0] ? this.typed(r, r.rows[0]) : null;
  }

  async rowLineage(
    schema: string,
    hsdsRecordId: string,
  ): Promise<RowLineage[] | 'absent'> {
    let r: Result;
    try {
      r = await this.raw(LineageSql.rowLineage(schema), [hsdsRecordId]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!NOT_VISIBLE.test(message)) throw this.unavailable(error);
      // The table is missing or hidden. A schema the role can see, with database-level future
      // grants, shows every table it has: then the table is truly absent (a refusal).
      // Anything else is a grant gap: unavailable.
      const visible = await this.read(LineageSql.eltSchemaVisible(), [
        identifier(schema),
      ]);
      if (Number(visible.rows[0]?.N ?? 0) > 0) return 'absent';
      throw this.unavailable(error);
    }
    return r.rows.map((row) => ({
      sourceTableId: String(row.SOURCE_TABLE_ID),
      sourceRecordId: String(row.SOURCE_RECORD_ID),
      runId: row.DAGSTER_RUN_ID == null ? null : String(row.DAGSTER_RUN_ID),
    }));
  }

  async latestRun(schema: string): Promise<string | null> {
    let r: Result;
    try {
      r = await this.raw(LineageSql.latestRun(schema), []);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!NOT_VISIBLE.test(message)) throw this.unavailable(error);
      const visible = await this.read(LineageSql.eltSchemaVisible(), [
        identifier(schema),
      ]);
      if (Number(visible.rows[0]?.N ?? 0) > 0) return null; // no PROV_RECORD_LINEAGE table
      throw this.unavailable(error);
    }
    const run = r.rows[0]?.DAGSTER_RUN_ID;
    return run == null ? null : String(run);
  }

  async sourceColumns(sourceFqn: string): Promise<string[]> {
    const r = await this.read(LineageSql.describe(sourceFqn), []);
    return r.rows
      .map((row) => String(row.name ?? row.NAME ?? ''))
      .filter(Boolean);
  }

  async sourceRow(
    sourceFqn: string,
    keyColumn: string,
    recordId: string,
    columns: readonly string[],
  ): Promise<WarehouseRow | null> {
    const r = await this.read(
      LineageSql.sourceRow(sourceFqn, keyColumn, columns),
      [recordId],
    );
    return r.rows[0] ? this.typed(r, r.rows[0]) : null;
  }
}
