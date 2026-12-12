import { DEFAULT_V2_ANSWER_CACHE_TTL_MS } from '../v2/search/v2-answer-cache';
import {
  NEED_LIST_TTL_MS,
  hasLabelWeight,
  needListCacheKey,
  packNeedList,
  unpackNeedList,
} from './hybrid-search.service';

const list = () => ({
  ids: ['a', 'b'],
  top: 3.5,
  scores: new Map([
    ['a', 3.5],
    ['b', 2],
  ]),
  complete: true,
  floor: 2,
  partial: false,
  itemWeights: new Map([
    ['a', 1],
    ['b', 0.9],
  ]),
  keys: new Map([
    ['a', 'k1'],
    ['b', 'k2'],
  ]),
  strong: ['a'],
});

describe('need list cache', () => {
  it('a stored list lives as long as a cached answer', () => {
    expect(NEED_LIST_TTL_MS).toBe(DEFAULT_V2_ANSWER_CACHE_TTL_MS);
  });

  it('a stored list reads back equal after a JSON round trip', () => {
    const stored = JSON.parse(JSON.stringify(packNeedList(list())));
    expect(unpackNeedList(stored)).toEqual(list());
  });

  it('a list without followers keys reads back without keys', () => {
    const { keys: _keys, ...plain } = list();
    void _keys;
    const stored = JSON.parse(JSON.stringify(packNeedList(plain)));
    expect(unpackNeedList(stored)).toEqual(plain);
  });

  it('a list stored without its strong ids is a miss', () => {
    const { strong: _strong, ...old } = packNeedList(list());
    void _strong;
    expect(unpackNeedList(JSON.parse(JSON.stringify(old)))).toBeUndefined();
  });

  it('a stored value of the wrong shape is a miss', () => {
    expect(unpackNeedList(undefined)).toBeUndefined();
    expect(unpackNeedList({ ids: 'x' })).toBeUndefined();
  });

  it('the key changes with the index, the filters and the dedupe flag', () => {
    const q = { bool: { filter: [{ term: { tenant_id: 't' } }] } };
    const base = needListCacheKey('idx1', q, false);
    expect(needListCacheKey('idx1', q, false)).toBe(base);
    expect(needListCacheKey('idx2', q, false)).not.toBe(base);
    expect(needListCacheKey('idx1', q, true)).not.toBe(base);
    expect(
      needListCacheKey(
        'idx1',
        { bool: { filter: [{ term: { tenant_id: 'u' } }] } },
        false,
      ),
    ).not.toBe(base);
  });
});

describe('hasLabelWeight', () => {
  const housing = [
    { code: 'N-HOU-01', tier: 'tier2' as const, score: 1, picked: true },
    { code: 'N-HOU', tier: 'tier1' as const, score: 1, picked: true },
  ];
  it('is true when a picked need carries a weight of 0.9 or more', () => {
    expect(
      hasLabelWeight({ sune_need_weights: { 'N-HOU-01': 0.9 } }, housing),
    ).toBe(true);
  });
  it('is false for a 0.8 tag, another area or no weights', () => {
    expect(
      hasLabelWeight({ sune_need_weights: { 'N-HOU-01': 0.8 } }, housing),
    ).toBe(false);
    expect(
      hasLabelWeight({ sune_need_weights: { 'N-FOD-01': 0.95 } }, housing),
    ).toBe(false);
    expect(hasLabelWeight(undefined, housing)).toBe(false);
  });
});
