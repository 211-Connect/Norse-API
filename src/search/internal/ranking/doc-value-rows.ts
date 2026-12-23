type Hit = {
  _id?: string | null;
  _index?: string;
  _seq_no?: number;
  fields?: Record<string, unknown>;
  matched_queries?: unknown;
};

/**
 * Reads fields without opening the stored document, which holds the embedding
 * and makes a read of 1,000 rows 8 times slower. A hit then has no `_id`; the
 * `id` field holds the same value.
 */
export const docValuesOnly = (fields: readonly string[]) => ({
  _source: false as const,
  stored_fields: '_none_',
  docvalue_fields: ['id', ...fields],
});

export function docValueOf(hit: Hit, field: string): string | undefined {
  const values = hit.fields?.[field];
  return Array.isArray(values) && typeof values[0] === 'string'
    ? values[0]
    : undefined;
}

export function withIds<T extends Hit>(hits: T[]): (T & { _id: string })[] {
  return hits.flatMap((hit) => {
    const _id = hit._id ?? docValueOf(hit, 'id');
    return _id === undefined || _id === null ? [] : [{ ...hit, _id }];
  });
}

/** `_seq_no` changes with every write, so stored facts never outlive the document. */
export const documentFactsCacheKey = (hit: Hit & { _id: string }): string =>
  `docfacts:v1:${hit._index}:${hit._id}:${hit._seq_no}`;

/**
 * A rank_features weight keeps 8 bits after the first, rounded down. This is
 * the largest weight the stored value can stand for, so a weight equal to a
 * cutoff still passes it.
 */
const weightOf = (stored: number): number =>
  stored + 2 ** (Math.floor(Math.log2(stored)) - 8);

/** The weights behind named linear rank_feature clauses: `group.code` -> score. */
export function tagWeightsOf(
  hit: Hit,
  boosts: ReadonlyMap<string, number>,
): Record<string, Record<string, number>> {
  const groups: Record<string, Record<string, number>> = {};
  const matched = hit.matched_queries;
  if (!matched || typeof matched !== 'object') return groups;
  for (const [field, score] of Object.entries(matched)) {
    const boost = boosts.get(field);
    if (!boost || typeof score !== 'number') continue;
    const [group, code] = field.split('.');
    (groups[group] ??= {})[code] = weightOf(Math.fround(score / boost));
  }
  return groups;
}
