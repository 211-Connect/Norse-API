import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Event } from '../contract';
import { fetchRow, needRows, searchRow, tableRows } from '../rows';
import { batch } from '../testing/events';

const MIGRATIONS = join(__dirname, '../../../../../analytics-db/migrations');
const MIGRATION = readFileSync(
  join(
    MIGRATIONS,
    readdirSync(MIGRATIONS).find((f) =>
      f.endsWith('_create_analytics_schema.sql'),
    )!,
  ),
  'utf8',
);

function tableColumns(table: string): string[] {
  const body = new RegExp(
    `CREATE TABLE analytics\\.${table} \\(([\\s\\S]*?)\\n\\) PARTITION BY`,
  ).exec(MIGRATION)![1];
  // Columns with a DEFAULT (inserted_at) are filled by the database.
  return [...body.matchAll(/^\s+([a-z_]+)\s+[a-z].*$/gm)]
    .filter((m) => !m[0].includes('DEFAULT'))
    .map((m) => m[1])
    .filter(
      (name) => !['primary', 'constraint', 'check', 'unique'].includes(name),
    );
}

describe('writer rows', () => {
  const { events } = batch();
  const [v2, v1, cache, fetch] = events as Event[];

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
    const row = searchRow(cache);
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
    expect(tableRows([fetch, v2]).map(([table]) => table)).toEqual([
      'search_events',
      'search_event_needs',
      'resource_fetch_events',
    ]);
  });

  it('fills every column of the migration', () => {
    expect(Object.keys(searchRow(v2)).sort()).toEqual(
      tableColumns('search_events').sort(),
    );
    expect(Object.keys(needRows(v2)[0]).sort()).toEqual(
      tableColumns('search_event_needs').sort(),
    );
    expect(Object.keys(fetchRow(fetch)).sort()).toEqual(
      tableColumns('resource_fetch_events').sort(),
    );
  });
});
