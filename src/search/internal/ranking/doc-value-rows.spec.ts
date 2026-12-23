import { documentFactsCacheKey, tagWeightsOf, withIds } from './doc-value-rows';

/** What Elasticsearch keeps of a rank_features weight: 8 bits after the first. */
const stored = (weight: number) => {
  const step = 2 ** (Math.floor(Math.log2(weight)) - 8);
  return Math.floor(weight / step) * step;
};

describe('tagWeightsOf', () => {
  const field = 'sune_need_weights.N-FOD-01';
  const weightOf = (weight: number, boost: number) =>
    tagWeightsOf(
      { matched_queries: { [field]: Math.fround(stored(weight) * boost) } },
      new Map([[field, boost]]),
    ).sune_need_weights['N-FOD-01'];

  it.each([0.7, 0.9])('a weight equal to the cutoff %s passes it', (cutoff) => {
    for (const boost of [1, 0.98, 0.35]) {
      expect(weightOf(cutoff, boost)).toBeGreaterThanOrEqual(cutoff);
      expect(weightOf(cutoff - 0.004, boost)).toBeLessThan(cutoff);
    }
  });

  it('reads no weight from a hit that names none', () => {
    expect(tagWeightsOf({ matched_queries: ['x'] }, new Map())).toEqual({});
    expect(tagWeightsOf({}, new Map([[field, 1]]))).toEqual({});
  });
});

describe('withIds', () => {
  it('takes the id from the doc value and drops a hit without one', () => {
    const hits = withIds([
      { fields: { id: ['a'] } },
      { _id: 'b' },
      { fields: {} },
    ]);
    expect(hits.map((h) => h._id)).toEqual(['a', 'b']);
  });
});

describe('documentFactsCacheKey', () => {
  it('changes with each write of the document', () => {
    const key = (_seq_no: number) =>
      documentFactsCacheKey({ _index: 'i', _id: 'a', _seq_no });
    expect(key(1)).not.toBe(key(2));
  });
});
