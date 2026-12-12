/**
 * The raw source table's key: the column PROV_RECORD_LINEAGE.SOURCE_RECORD_ID refers to.
 *
 * Most raw tables use ID. Where a source names it otherwise the table is listed here. When no
 * candidate exists the answer is null: the key is never guessed (resolver.py fell back to ID,
 * which made every RTM_SITE read fail).
 */

const KEY_COLUMNS_BY_TABLE: Readonly<Record<string, readonly string[]>> = {
  WELLSKY_SERVICE: ['PROVIDER_SERVICE_CODE_ID'],
  RTM_SITE: ['SITEID'],
};

const DEFAULT_KEY_COLUMNS = ['ID', 'ORIGINAL_ID', 'RECORD_ID'] as const;

export function pickKeyColumn(
  table: string,
  columns: readonly string[],
): string | null {
  const present = new Set(columns.map((c) => c.toUpperCase()));
  const candidates = [
    ...(KEY_COLUMNS_BY_TABLE[table.toUpperCase()] ?? []),
    ...DEFAULT_KEY_COLUMNS,
  ];
  return candidates.find((c) => present.has(c)) ?? null;
}
