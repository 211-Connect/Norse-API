/**
 * Fakes over the shared lineage fixture (dagster lib/provenance/tests/fixtures/lineage_contract,
 * copied to ./lineage-contract). They answer the evaluator's reads from the fixture's rows, and
 * Mongo filters with the subset of the query language lineage uses, so the real query building
 * in lineage-events.ts is exercised. Test-only: excluded from the build.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  LineageEventsCollection,
  LineageWarehouse,
  RowLineage,
  SearchIds,
  WarehouseRow,
} from '../lineage.ports';
import type { ProvenanceCell, RefusalReason } from '../lineage.types';

type Json = Record<string, any>;

const DIR = join(__dirname, 'lineage-contract');
const read = (name: string): Json =>
  JSON.parse(readFileSync(join(DIR, name), 'utf8'));

export interface FixtureCase {
  id: string;
  data: 'real' | 'constructed';
  overlay?: Json[];
  request: Omit<ProvenanceCell, 'key'>;
  expected:
    | {
        eligibility: 'eligible';
        target: { table: string; recordId: string; column: string };
      }
    | { eligibility: 'refused'; reason: RefusalReason; settles: boolean };
}

export interface Fixture {
  events: Json[];
  tables: Record<string, Json>;
  absentTables: Set<string>;
  services: Json[];
  organizations: Json[];
}

export const fixtureCases = (): FixtureCase[] => read('cases.json').cases;

export function loadFixture(): Fixture {
  const records = read('records.json');
  return {
    events: read('events.json').events,
    tables: Object.fromEntries(
      Object.entries(records.snowflake.tables as Record<string, Json>).map(
        ([k, v]) => [k.toUpperCase(), v],
      ),
    ),
    absentTables: new Set(
      (records.snowflake.absentTables as string[]).map((t) => t.toUpperCase()),
    ),
    services: records.searchEngine.services,
    organizations: records.searchEngine.organizations,
  };
}

/** The fixture with a case's overlay applied (README: overlay ops). */
export function withOverlay(fixture: Fixture, overlay: Json[] = []): Fixture {
  const f: Fixture = structuredClone({
    ...fixture,
    absentTables: [...fixture.absentTables],
  }) as any;
  f.absentTables = new Set(fixture.absentTables);
  for (const op of overlay) {
    if (op.document) {
      const doc = f.events.find((e) => e._id === op.document);
      if (!doc)
        throw new Error(`overlay names unknown document ${op.document}`);
      const path: (string | number)[] = op.path;
      let at: any = doc;
      for (const step of path.slice(0, -1)) at = at[step];
      const last = path[path.length - 1];
      if (op.op === 'unset') delete at[last];
      else at[last] = op.value;
      continue;
    }
    const rows: Json[] = f.tables[String(op.table).toUpperCase()].rows;
    if (op.op === 'insert') rows.push({ ...op.row });
    else if (op.op === 'set') {
      const hits = rows.filter((r) =>
        Object.entries(op.where).every(([k, v]) => r[k] === v),
      );
      if (hits.length !== 1)
        throw new Error(`overlay set matches ${hits.length} rows`);
      Object.assign(hits[0], op.values);
    } else throw new Error(`unknown overlay op ${op.op}`);
  }
  return f;
}

// --- Mongo: the query subset lineage-events.ts uses ---------------------------------------

function valuesAt(doc: unknown, path: string[]): unknown[] {
  if (path.length === 0) return [doc];
  if (Array.isArray(doc)) return doc.flatMap((item) => valuesAt(item, path));
  if (doc && typeof doc === 'object' && path[0] in (doc as Json)) {
    return valuesAt((doc as Json)[path[0]], path.slice(1));
  }
  return [];
}

export function matchesFilter(doc: Json, filter: Json): boolean {
  return Object.entries(filter).every(([field, cond]) => {
    const values = valuesAt(doc, field.split('.'));
    if (!cond || typeof cond !== 'object') return values.includes(cond);
    if ('$exists' in cond) return values.length > 0 === Boolean(cond.$exists);
    if ('$regex' in cond) {
      const re = new RegExp(
        cond.$regex,
        String(cond.$options ?? '').includes('i') ? 'i' : '',
      );
      return values.some((v) => typeof v === 'string' && re.test(v));
    }
    if ('$elemMatch' in cond) {
      return values.some(
        (v) =>
          Array.isArray(v) &&
          v.some(
            (e) =>
              e && typeof e === 'object' && matchesFilter(e, cond.$elemMatch),
          ),
      );
    }
    throw new Error(`unsupported Mongo condition ${JSON.stringify(cond)}`);
  });
}

export class FixtureEvents implements LineageEventsCollection {
  readonly filters: Json[] = [];
  constructor(private readonly events: Json[]) {}
  async find(filter: Json, sort: Record<string, 1 | -1>) {
    this.filters.push(filter);
    const hits = this.events.filter((e) => matchesFilter(e, filter));
    for (const [key, dir] of Object.entries(sort).reverse()) {
      hits.sort(
        (a, b) =>
          String(a[key] ?? '').localeCompare(String(b[key] ?? '')) *
          (dir < 0 ? -1 : 1),
      );
    }
    return hits.map((h) => structuredClone(h));
  }

  async findOne(filter: Json, sort: Record<string, 1 | -1>) {
    this.filters.push(filter);
    const hits = this.events.filter((e) => matchesFilter(e, filter));
    for (const [key, dir] of Object.entries(sort).reverse()) {
      hits.sort(
        (a, b) =>
          String(a[key] ?? '').localeCompare(String(b[key] ?? '')) *
          (dir < 0 ? -1 : 1),
      );
    }
    return hits[0] ? structuredClone(hits[0]) : null;
  }
}

export class FixtureSearchIds implements SearchIds {
  constructor(private readonly f: Fixture) {}
  async serviceStagingId(id: string) {
    return (
      this.f.services.find((s) => s.serviceId === id)?.stagingServiceId ?? null
    );
  }
  async organizationStagingId(id: string) {
    const org = this.f.organizations.find((o) => o.organizationId === id);
    if (org?.stagingOrganizationId) return org.stagingOrganizationId;
    return (
      this.f.services.find((s) => s.organizationId === id)?.organization?.ID ??
      null
    );
  }
}

// --- Snowflake ------------------------------------------------------------------------------

export class FixtureWarehouse implements LineageWarehouse {
  constructor(private readonly f: Fixture) {}

  private table(fqn: string): Json {
    const key = fqn.toUpperCase();
    if (this.f.absentTables.has(key) || !this.f.tables[key]) {
      throw new Error(`Object '${key}' does not exist or not authorized.`);
    }
    return this.f.tables[key];
  }

  private typed(table: Json, row: Json): WarehouseRow {
    const out: WarehouseRow = {};
    for (const [column, type] of Object.entries(
      table.columns as Record<string, string>,
    )) {
      out[column.toUpperCase()] = { type, value: row[column] ?? null };
    }
    return out;
  }

  async writerSchema(id: string) {
    const rows: Json[] = this.table(
      'SERVICENET.SERVICENET_AUTH.RESOURCE_WRITERS',
    ).rows;
    return rows.find((r) => r.RESOURCE_WRITER_ID === id)?.SOURCE_SCHEMA ?? null;
  }

  async stagingRow(schema: string, table: string, id: string) {
    const fqn = `NORSE_STAGING.${schema}.${table}`.toUpperCase();
    if (!this.f.tables[fqn]) return null; // the fixture holds only the tables the cases read
    const t = this.table(fqn);
    const row = (t.rows as Json[]).find((r) => r.ID === id);
    return row ? this.typed(t, row) : null;
  }

  async translationRow(
    schema: string,
    table: string,
    parentColumn: string,
    parentId: string,
    locale: string,
  ) {
    const fqn = `NORSE_STAGING.${schema}.${table}`.toUpperCase();
    if (!this.f.tables[fqn]) return null;
    const t = this.table(fqn);
    const row = (t.rows as Json[]).find(
      (r) => r[parentColumn] === parentId && r.LOCALE === locale,
    );
    return row ? this.typed(t, row) : null;
  }

  async rowLineage(
    schema: string,
    id: string,
  ): Promise<RowLineage[] | 'absent'> {
    const fqn = `NORSE_ELT.${schema}.PROV_RECORD_LINEAGE`.toUpperCase();
    if (this.f.absentTables.has(fqn)) return 'absent';
    const t = this.f.tables[fqn];
    if (!t) return [];
    const rows = (t.rows as Json[])
      .filter((r) => r.HSDS_RECORD_ID === id)
      .sort((a, b) => String(b.CREATED_AT).localeCompare(String(a.CREATED_AT)));
    // The newest run's rows only, as the Snowflake read's QUALIFY keeps them.
    const run = rows[0]?.DAGSTER_RUN_ID ?? null;
    return rows
      .filter((r) => (r.DAGSTER_RUN_ID ?? null) === run)
      .map((r) => ({
        sourceTableId: r.SOURCE_TABLE_ID,
        sourceRecordId: r.SOURCE_RECORD_ID,
        runId: r.DAGSTER_RUN_ID ?? null,
      }));
  }

  async latestRun(schema: string) {
    const fqn = `NORSE_ELT.${schema}.PROV_RECORD_LINEAGE`.toUpperCase();
    const rows = ((this.f.tables[fqn]?.rows ?? []) as Json[])
      .slice()
      .sort((a, b) => String(b.CREATED_AT).localeCompare(String(a.CREATED_AT)));
    return rows[0]?.DAGSTER_RUN_ID ?? null;
  }

  async sourceColumns(fqn: string) {
    return Object.keys(this.table(fqn).columns);
  }

  async sourceRow(
    fqn: string,
    keyColumn: string,
    recordId: string,
    columns: readonly string[],
  ) {
    const t = this.table(fqn);
    const known = Object.keys(t.columns).map((c) => c.toUpperCase());
    for (const c of [keyColumn, ...columns]) {
      if (!known.includes(c.toUpperCase()))
        throw new Error(`invalid identifier '${c}'`);
    }
    const row = (t.rows as Json[]).find(
      (r) => String(r[keyColumn]) === recordId,
    );
    if (!row) return null;
    const typed = this.typed(t, row);
    return Object.fromEntries(
      columns.map((c) => [c.toUpperCase(), typed[c.toUpperCase()]]),
    );
  }
}

export function fixtureSources(f: Fixture) {
  return {
    events: new FixtureEvents(f.events),
    search: new FixtureSearchIds(f),
    warehouse: new FixtureWarehouse(f),
  };
}
