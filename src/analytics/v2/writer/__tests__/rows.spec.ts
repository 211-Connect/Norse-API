import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REFINEMENT_TYPES } from '../../../contract/analytics-event.constants';
import { fixture } from '../../../contract/testing/contract-fixtures';
import {
  Event,
  fetchRow,
  needRows,
  resourceInteractionRow,
  searchRow,
  searchStepRow,
  tableRows,
  uiRow,
  visitLinkRow,
} from '../rows';
import { sampleBatch } from '../testing/events';

const MIGRATIONS_DIR = join(
  __dirname,
  '../../../../../analytics-db/migrations',
);
// The schema itself, all migrations: the column test below fails when they and rows.ts drift apart.
const SCHEMA_SQL = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map(
    (f) =>
      readFileSync(join(MIGRATIONS_DIR, f), 'utf8').split('-- migrate:down')[0],
  )
  .join('\n');

function tableColumns(table: string): string[] {
  const body = new RegExp(
    `CREATE TABLE analytics\\.${table} \\(([\\s\\S]*?)\\n\\) PARTITION BY`,
  ).exec(SCHEMA_SQL)![1];
  // Columns a later migration added.
  const added = SCHEMA_SQL.matchAll(
    new RegExp(
      `^ALTER TABLE analytics\\.${table} ADD COLUMN ([a-z_]+) .*$`,
      'gm',
    ),
  );
  // Columns with a DEFAULT (inserted_at) are filled by the database.
  return [...body.matchAll(/^\s+([a-z_]+)\s+[a-z].*$/gm), ...added]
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
    expect(row.sort).toBeNull();
    expect(searchRow({ ...v2, sort: 'name' }).sort).toBe('name');
    expect(row.query_label).toBeNull();
    expect(searchRow({ ...v2, queryLabel: 'Food' }).query_label).toBe('Food');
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
      ...BROWSER_TABLES,
    ]);
  });

  it('counts only rows of event tables as events, not needs', () => {
    expect(
      tableRows([v2]).map(({ table, countsEvents }) => [table, countsEvents]),
    ).toEqual([
      ['search_events', true],
      ['search_event_needs', false],
      ['resource_fetch_events', true],
      ...BROWSER_TABLES.map((table) => [table, true]),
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
    for (const [table, toRow, name] of [
      [
        'resource_interaction_events',
        resourceInteractionRow,
        'favorite_add_to_list',
      ],
      ['ui_events', uiRow, 'alert_click'],
      ['search_step_events', searchStepRow, 'search_step.confirmed'],
      ['visit_links', visitLinkRow, 'visit_link'],
    ] as const) {
      expect(Object.keys(toRow(fixture(name) as Event)).sort()).toEqual(
        tableColumns(table).sort(),
      );
    }
  });

  it('knows every refinement type the contract allows', () => {
    // The last CHECK wins: a later migration replaces it.
    const checks = [
      ...SCHEMA_SQL.matchAll(/CHECK \(refinement_type IN \(([^)]*)\)/g),
    ];
    const list = checks[checks.length - 1][1];
    const inDatabase = [...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(inDatabase.sort()).toEqual([...REFINEMENT_TYPES].sort());
  });

  it('puts each browser event in its table', () => {
    const names = [
      'resource_viewed.search-card',
      'phone_click.search-card',
      'favorite_add_to_list',
      'language_switch',
      'sms_click',
      'highlight_click',
      'search_step.options-shown',
      'search_step.prediction-failed',
      'visit_link',
    ];
    const byTable = Object.fromEntries(
      tableRows(names.map((name) => fixture(name) as Event)).map(
        ({ table, rows }) => [table, rows.length],
      ),
    );
    expect(byTable).toEqual({
      search_events: 0,
      search_event_needs: 0,
      resource_fetch_events: 0,
      resource_interaction_events: 3,
      ui_events: 3,
      search_step_events: 2,
      visit_links: 1,
    });
  });

  it('maps a browser event: header, user place, nulls for fields it lacks', () => {
    const viewed = fixture('resource_viewed.search-card') as Event;
    const row = resourceInteractionRow(viewed);
    expect(row).toMatchObject({
      session_id: viewed.sessionId,
      client_ts: viewed.clientTs,
      locale: 'en',
      user_county_fips: '53077',
      entry: 'search_card',
      placement: null,
      favorite_list_id: null,
    });
    const step = searchStepRow(fixture('search_step.dismissed') as Event);
    expect(step).toMatchObject({
      user_zip: null,
      search_id: null,
      option_codes: null,
      toggles: 2,
      seconds_to_answer: 41.25,
    });
  });
});

const BROWSER_TABLES = [
  'resource_interaction_events',
  'ui_events',
  'search_step_events',
  'visit_links',
];
