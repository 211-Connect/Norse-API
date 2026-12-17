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
  // VisionLink (WA211 v2, ISS-3070): each API table is keyed by its entity's id.
  VISIONLINK_CONNECT211_AGENCY_API: ['AGENCY_ID'],
  VISIONLINK_CONNECT211_PROGRAM_API: ['PROGRAM_ID'],
  VISIONLINK_CONNECT211_SERVICE_API: ['SERVICE_ID'],
  VISIONLINK_CONNECT211_SITE_API: ['SITE_ID'],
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
