/**
 * SUNE need and urgency enrichment written by Dagster onto hybrid_search_resources_*
 * documents. The enrichment is proprietary and this API is open source:
 * search may query or boost on these fields, but responses must never
 * include them (David, 2026-11-12, ISS-2754).
 */
export const SUNE_ENRICHMENT_FIELDS = [
  'sune_needs',
  'sune_need_weights',
  'sune_urgency_weights',
  'sune_scorecard_version',
] as const;

/** Every Dagster label family is private by prefix, so a new field in a family needs no code change here. */
export const PRIVATE_FIELD_PREFIXES = ['crisis_', 'elig_'] as const;

/** The one strip list: `_source` excludes for ES and the keys `stripEnrichment` deletes. */
export const PRIVATE_SOURCE_EXCLUDES: string[] = [
  ...SUNE_ENRICHMENT_FIELDS,
  ...PRIVATE_FIELD_PREFIXES.map((prefix) => `${prefix}*`),
];

const isPrivateField = (field: string): boolean =>
  (SUNE_ENRICHMENT_FIELDS as readonly string[]).includes(field) ||
  PRIVATE_FIELD_PREFIXES.some((prefix) => field.startsWith(prefix));

/** Returns a shallow copy of `source` without the SUNE, crisis_* and elig_* fields. */
export function stripEnrichment<T extends object | undefined>(source: T): T {
  if (source === undefined || source === null) return source;
  return Object.fromEntries(
    Object.entries(source).filter(([field]) => !isPrivateField(field)),
  ) as T;
}
