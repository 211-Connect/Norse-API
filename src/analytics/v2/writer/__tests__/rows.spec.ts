import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Event } from '../event';
import { fetchRow, needRows, searchRow, tableRows } from '../rows';
import { sampleBatch } from '../testing/events';

const MIGRATIONS_DIR = join(
  __dirname,
  '../../../../../analytics-db/migrations',
);
// The schema itself: the column test below fails when the migration and rows.ts drift apart.
const SCHEMA_SQL = readFileSync(
  join(
    MIGRATIONS_DIR,
    readdirSync(MIGRATIONS_DIR).find((f) =>
      f.endsWith('_create_analytics_schema.sql'),
    )!,
  ),
  'utf8',
);

function tableColumns(table: string): string[] {
  const body = new RegExp(
    `CREATE TABLE analytics\\.${table} \\(([\\s\\S]*?)\\n\\) PARTITION BY`,
  ).exec(SCHEMA_SQL)![1];
  // Columns with a DEFAULT (inserted_at) are filled by the database.
  return [...body.matchAll(/^\s+([a-z_]+)\s+[a-z].*$/gm)]
    .filter((m) => !m[0].includes('DEFAULT'))
    .map((m) => m[1])
    .filter(
      (name) => !['primary', 'constraint', 'check', 'unique'].includes(name),
    );
}

describe('writer rows', () => {
  const { events } = sampleBatch();
  const [v2, v1, cacheHit, resourceFetch] = events as Event[];

  it('maps nested fields of a search', () => {
    const row = searchRow(v2);
    expect(row.place_state).toBe((v2.place as Record<string, unknown>).state);
    expect(row.request_needs).toEqual(
      (v2.request as Record<string, unknown>).needs,
    );
    expect(row.result_limit).toBe(v2.limit);
    expect(row.request_id).toBe(v2.requestId);
    expect(row.results_from_search_id).toBeNull();
  });

  it('a cache hit has no call fields', () => {
    const row = searchRow(cacheHit);
    expect(row.request_id).toBeNull();
    expect(row.latency_ms).toBeNull();
    expect(row.cache_classify).toBeNull();
    expect(row.results_from_search_id).toBe(v1.searchId);
  });

  it('numbers needs from 1', () => {
    const rows = needRows(v2);
    expect(rows.map((r) => r.position)).toEqual(rows.map((_, i) => i + 1));
    expect(needRows(v1)).toEqual([]);
  });

  it('writes the tables in a fixed order', () => {
    expect(tableRows([resourceFetch, v2]).map(({ table }) => table)).toEqual([
      'search_events',
      'search_event_needs',
      'resource_fetch_events',
    ]);
  });

  it('counts only rows of event tables as events, not needs', () => {
    expect(
      tableRows([v2]).map(({ table, countsEvents }) => [table, countsEvents]),
    ).toEqual([
      ['search_events', true],
      ['search_event_needs', false],
      ['resource_fetch_events', true],
    ]);
  });

  it('fills every column of the migration', () => {
    expect(Object.keys(searchRow(v2)).sort()).toEqual(
      tableColumns('search_events').sort(),
    );
    expect(Object.keys(needRows(v2)[0]).sort()).toEqual(
      tableColumns('search_event_needs').sort(),
    );
    expect(Object.keys(fetchRow(resourceFetch)).sort()).toEqual(
      tableColumns('resource_fetch_events').sort(),
    );
  });
});
