import { CUTOFFS } from '../v2/rules/config';
import { DEFAULT_V2_ANSWER_CACHE_TTL_MS } from '../v2/search/v2-answer-cache';
import {
  NEED_LIST_TTL_MS,
  hasLabelWeight,
  hasLabelWeightInEachArea,
  HybridSearchService,
  needListCacheKey,
  packNeedList,
  strongIdsOf,
  unpackNeedList,
} from './hybrid-search.service';

type NeedList = Required<Omit<Parameters<typeof packNeedList>[0], 'names'>>;

const list = (): NeedList => ({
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
  labelled: ['a', 'b'],
  rows: new Map([['a', { service: 's', org: 'o', orgId: '1' }]]),
  facts: new Map([['a', { docId: 'a', key: 'k1', elig_status: 'open' }]]),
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
    const base = needListCacheKey('idx1', q, false, []);
    expect(needListCacheKey('idx1', q, false, [])).toBe(base);
    expect(needListCacheKey('idx2', q, false, [])).not.toBe(base);
    expect(needListCacheKey('idx1', q, true, [])).not.toBe(base);
    expect(
      needListCacheKey(
        'idx1',
        { bool: { filter: [{ term: { tenant_id: 'u' } }] } },
        false,
        [],
      ),
    ).not.toBe(base);
  });
});

describe('need list key', () => {
  const q = { bool: { filter: [{ term: { tenant_id: 't' } }] } };
  const terms = (picked: boolean, tier: 'tier1' | 'tier2' = 'tier2') => [
    { code: 'N-HOU-01', tier, score: 1, picked },
  ];

  it('the key changes with the tier and the picked flag of the need terms', () => {
    const base = needListCacheKey('idx1', q, false, terms(true));
    expect(needListCacheKey('idx1', q, false, terms(true))).toBe(base);
    expect(needListCacheKey('idx1', q, false, terms(false))).not.toBe(base);
    expect(needListCacheKey('idx1', q, false, terms(true, 'tier1'))).not.toBe(
      base,
    );
  });

  it('the key changes with the score of an unpicked need term, not with a picked one', () => {
    const scored = (score: number, picked: boolean) => [
      { code: 'N-HOU-03', tier: 'tier2' as const, score, picked },
    ];
    expect(needListCacheKey('idx1', q, false, scored(0.6, false))).not.toBe(
      needListCacheKey('idx1', q, false, scored(0.9, false)),
    );
    expect(needListCacheKey('idx1', q, false, scored(0.6, true))).toBe(
      needListCacheKey('idx1', q, false, scored(0.9, true)),
    );
  });

  it('the key changes with the need tag cutoffs', () => {
    const before = needListCacheKey('idx1', q, false, terms(true));
    const label = CUTOFFS.needTags.label;
    try {
      CUTOFFS.needTags.label = label - 0.1;
      expect(needListCacheKey('idx1', q, false, terms(true))).not.toBe(before);
    } finally {
      CUTOFFS.needTags.label = label;
    }
  });
});

describe('strongIdsOf', () => {
  it('reads the strong ids of a complete need list', () => {
    expect(strongIdsOf(list())).toEqual(['a']);
  });

  it('a missing, partial or strong-less need list has no strong ids (an empty tab)', () => {
    expect(strongIdsOf(undefined)).toEqual([]);
    expect(strongIdsOf({ ...list(), partial: true })).toEqual([]);
    const { strong: _strong, ...plain } = list();
    void _strong;
    expect(strongIdsOf(plain)).toEqual([]);
  });
});

describe('need list cache scope', () => {
  const terms = [
    { code: 'N-HOU-01', tier: 'tier2' as const, score: 1, picked: true },
  ];
  const q = { bool: { filter: [] } };
  const build = () => {
    const getMany = jest.fn().mockResolvedValue([undefined]);
    const setMany = jest.fn().mockResolvedValue(undefined);
    const fetchRankedList = jest.fn().mockResolvedValue(list());
    const service = Object.create(HybridSearchService.prototype) as never as {
      runRankedList: (...a: unknown[]) => Promise<unknown>;
    };
    Object.assign(service, {
      requestCacheService: { getMany, setMany },
      fetchRankedList,
    });
    return { service, getMany, setMany, fetchRankedList };
  };
  const args = { index: 'idx1', preference: 'p' };

  it('the main search need list never reads or writes the cache', async () => {
    const { service, getMany, setMany, fetchRankedList } = build();
    await service.runRankedList(args, 'hybrid_rrf_need', q, false, terms);
    expect(getMany).not.toHaveBeenCalled();
    expect(setMany).not.toHaveBeenCalled();
    expect(fetchRankedList).toHaveBeenCalledTimes(1);
  });

  it('a tab call need list reads and writes the cache', async () => {
    const { service, getMany, setMany } = build();
    await service.runRankedList(
      { ...args, cacheNeedList: true },
      'hybrid_rrf_need',
      q,
      false,
      terms,
    );
    expect(getMany).toHaveBeenCalledTimes(1);
    expect(setMany).toHaveBeenCalledTimes(1);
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

describe('hasLabelWeightInEachArea', () => {
  const terms = [
    { code: 'N-FOD-01', tier: 'tier2' as const, score: 1, picked: true },
    { code: 'N-HOU-02', tier: 'tier2' as const, score: 1, picked: true },
  ];
  const areas = [['N-FOD-01'], ['N-HOU-02']];
  it('is true when every area has a tag at label weight', () => {
    expect(
      hasLabelWeightInEachArea(
        { sune_need_weights: { 'N-FOD-01': 0.95, 'N-HOU-02': 0.9 } },
        terms,
        areas,
      ),
    ).toBe(true);
  });
  it('is false when one area has only a weak tag or none', () => {
    expect(
      hasLabelWeightInEachArea(
        { sune_need_weights: { 'N-FOD-01': 0.95, 'N-HOU-02': 0.5 } },
        terms,
        areas,
      ),
    ).toBe(false);
    expect(
      hasLabelWeightInEachArea(
        { sune_need_weights: { 'N-FOD-01': 0.95 } },
        terms,
        areas,
      ),
    ).toBe(false);
  });
  it('skips an area that has no term', () => {
    expect(
      hasLabelWeightInEachArea(
        { sune_need_weights: { 'N-FOD-01': 0.95 } },
        terms,
        [['N-FOD-01'], ['N-LEG-01']],
      ),
    ).toBe(true);
  });
  it('with no areas it is the any-area rule', () => {
    expect(
      hasLabelWeightInEachArea(
        { sune_need_weights: { 'N-FOD-01': 0.95 } },
        terms,
        [],
      ),
    ).toBe(true);
  });
});

describe('needListCacheKey areas', () => {
  const terms = [
    { code: 'N-FOD-01', tier: 'tier2' as const, score: 1, picked: true },
  ];
  it('differs when the areas that must each hold a label tag differ', () => {
    const one = needListCacheKey('i', {}, false, terms, [['N-FOD-01']]);
    const two = needListCacheKey('i', {}, false, terms, [
      ['N-FOD-01'],
      ['N-HOU-02'],
    ]);
    expect(one).not.toBe(two);
  });
});
