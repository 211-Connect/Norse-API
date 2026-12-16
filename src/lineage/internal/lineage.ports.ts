import type { TypedValue } from './value-text';

/** The lineage could not be asked right now: a 503 for the whole request, never stored. */
export class LineageUnavailableError extends Error {}

/** A row: column name (upper case) to typed value. */
export type WarehouseRow = Record<string, TypedValue>;

export interface RowLineage {
  sourceTableId: string;
  sourceRecordId: string;
  runId: string | null;
}

/** openlineage.events, as far as lineage reads it. */
export interface LineageEventsCollection {
  findOne(
    filter: Record<string, unknown>,
    sort: Record<string, 1 | -1>,
  ): Promise<Record<string, unknown> | null>;
  /** Every match, sorted; for Field Lineage, which reads all of a writer's ELT models. */
  find(
    filter: Record<string, unknown>,
    sort: Record<string, 1 | -1>,
  ): Promise<Record<string, unknown>[]>;
}

/** search_engine id translation: a search-space id to its staging id. */
export interface SearchIds {
  serviceStagingId(searchId: string): Promise<string | null>;
  organizationStagingId(searchId: string): Promise<string | null>;
}

/**
 * The warehouse reads lineage needs. Implementations check every name with identifiers.ts
 * and throw LineageUnavailableError when they cannot read (connection, permission, timeout).
 */
export interface LineageWarehouse {
  /** SERVICENET_AUTH.RESOURCE_WRITERS.SOURCE_SCHEMA, or null for an unknown writer. */
  writerSchema(resourceWriterId: string): Promise<string | null>;
  /** One NORSE_STAGING row by ID. */
  stagingRow(
    schema: string,
    table: string,
    id: string,
  ): Promise<WarehouseRow | null>;
  /** One NORSE_STAGING translation row by its parent id and locale. */
  translationRow(
    schema: string,
    table: string,
    parentColumn: string,
    parentId: string,
    locale: string,
  ): Promise<WarehouseRow | null>;
  /**
   * The PROV_RECORD_LINEAGE rows of an HSDS record's newest run, newest first: one per source
   * row the record was built from (ISS-3064: a Whatcom service records its Airtable Resource and
   * its Service). Empty when the record has none. 'absent' when the writer's schema is readable
   * but has no PROV_RECORD_LINEAGE table (a refusal, not unavailability).
   */
  rowLineage(
    schema: string,
    hsdsRecordId: string,
  ): Promise<RowLineage[] | 'absent'>;
  /** The newest PROV_RECORD_LINEAGE run id of a writer schema (the lineage epoch), or null. */
  latestRun(schema: string): Promise<string | null>;
  /** The columns of a raw source table (DESCRIBE TABLE). */
  sourceColumns(sourceFqn: string): Promise<string[]>;
  /** Candidate columns of one raw source row, by its key. */
  sourceRow(
    sourceFqn: string,
    keyColumn: string,
    recordId: string,
    columns: readonly string[],
  ): Promise<WarehouseRow | null>;
}

export const LINEAGE_EVENTS = Symbol('LINEAGE_EVENTS');
export const SEARCH_IDS = Symbol('SEARCH_IDS');
export const LINEAGE_WAREHOUSE = Symbol('LINEAGE_WAREHOUSE');
