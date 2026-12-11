import {
  PINNED_GATE_FRACTION,
  demoteFarPins,
  foldPinsByService,
  pinnedGateUsesQuery,
  selectGatedPinnedIds,
  v2PinnedState,
  v2RankingPinnedMode,
} from './pinned-gate';

describe('selectGatedPinnedIds', () => {
  it('passes a score equal to fraction x top (inclusive)', () => {
    expect(selectGatedPinnedIds([{ id: 'a', score: 8 }], 10, 0.8)).toEqual([
      'a',
    ]);
  });

  it('drops a score below the threshold', () => {
    expect(selectGatedPinnedIds([{ id: 'a', score: 7.9 }], 10, 0.8)).toEqual(
      [],
    );
  });

  it('returns [] when the top other score is 0 or not finite', () => {
    const hits = [{ id: 'a', score: 5 }];
    expect(selectGatedPinnedIds(hits, 0)).toEqual([]);
    expect(selectGatedPinnedIds(hits, NaN)).toEqual([]);
    expect(selectGatedPinnedIds(hits, Infinity)).toEqual([]);
    expect(selectGatedPinnedIds(hits, -1)).toEqual([]);
  });

  it('drops non-positive and non-finite scores', () => {
    expect(
      selectGatedPinnedIds(
        [
          { id: 'a', score: 0 },
          { id: 'b', score: -3 },
          { id: 'c', score: NaN },
          { id: 'd', score: 5 },
        ],
        1,
        0,
      ),
    ).toEqual(['d']);
  });

  it('orders by score descending, then id ascending, without duplicates', () => {
    expect(
      selectGatedPinnedIds(
        [
          { id: 'b', score: 9 },
          { id: 'a', score: 9 },
          { id: 'c', score: 10 },
          { id: 'a', score: 9 },
        ],
        10,
        0.85,
      ),
    ).toEqual(['c', 'a', 'b']);
  });

  it('uses the default fraction', () => {
    expect(PINNED_GATE_FRACTION).toBe(0.955);
    expect(selectGatedPinnedIds([{ id: 'a', score: 9.6 }], 10)).toEqual(['a']);
    expect(selectGatedPinnedIds([{ id: 'a', score: 9.5 }], 10)).toEqual([]);
  });

  it('honours a custom fraction', () => {
    const hits = [{ id: 'a', score: 5 }];
    expect(selectGatedPinnedIds(hits, 10, 0.5)).toEqual(['a']);
    expect(selectGatedPinnedIds(hits, 10, 0.6)).toEqual([]);
  });
});

describe('pinnedGateUsesQuery', () => {
  it('is true only for v2, ranked, non-blank query', () => {
    expect(
      pinnedGateUsesQuery({ v2: true, rank: true, queryStr: 'food' }),
    ).toBe(true);
    expect(
      pinnedGateUsesQuery({ v2: false, rank: true, queryStr: 'food' }),
    ).toBe(false);
    expect(pinnedGateUsesQuery({ v2: true, rank: true, queryStr: '' })).toBe(
      false,
    );
    expect(pinnedGateUsesQuery({ v2: true, rank: true, queryStr: '  ' })).toBe(
      false,
    );
    expect(
      pinnedGateUsesQuery({ v2: true, rank: false, queryStr: 'food' }),
    ).toBe(false);
  });
});

describe('v2PinnedState', () => {
  it('maps ignore to do_not_care and boost or top to care', () => {
    expect(v2PinnedState('ignore')).toBe('do_not_care');
    expect(v2PinnedState('boost')).toBe('care');
    expect(v2PinnedState('top')).toBe('care');
  });
});

describe('v2RankingPinnedMode', () => {
  it('is ignore when the tenant does not care, whatever the query or sort', () => {
    expect(
      v2RankingPinnedMode({ mode: 'ignore', queryStr: '', sort: undefined }),
    ).toBe('ignore');
  });

  it('is ignore with a non-empty query (the gate decides the lead)', () => {
    for (const mode of ['boost', 'top'] as const) {
      expect(
        v2RankingPinnedMode({ mode, queryStr: 'food', sort: 'relevance' }),
      ).toBe('ignore');
    }
  });

  it('is top for browse with relevance or no sort, for boost and top alike', () => {
    for (const mode of ['boost', 'top'] as const) {
      for (const queryStr of ['', '   ']) {
        expect(v2RankingPinnedMode({ mode, queryStr, sort: undefined })).toBe(
          'top',
        );
        expect(v2RankingPinnedMode({ mode, queryStr, sort: 'relevance' })).toBe(
          'top',
        );
      }
    }
  });

  it('is ignore for browse with an explicit sort', () => {
    expect(
      v2RankingPinnedMode({ mode: 'top', queryStr: '', sort: 'name' }),
    ).toBe('ignore');
  });
});

describe('demoteFarPins', () => {
  const mi = (n: number) => n * 1609.344;
  const base = {
    crisisIds: [] as string[],
    radiusMiles: 0,
  };

  it('moves a far pinned service from rank 1 to rank 3', () => {
    const out = demoteFarPins({
      ...base,
      ordered: ['farpin', 'a', 'b', 'c'],
      pinIds: ['farpin'],
      meters: new Map([['farpin', mi(120)]]),
    });
    expect(out).toEqual(['a', 'b', 'farpin', 'c']);
  });

  it('keeps a near pinned service first', () => {
    const ordered = ['nearpin', 'a', 'b'];
    expect(
      demoteFarPins({
        ...base,
        ordered,
        pinIds: ['nearpin'],
        meters: new Map([['nearpin', mi(3)]]),
      }),
    ).toBe(ordered);
  });

  it('uses the request radius when it is set', () => {
    const args = {
      ...base,
      ordered: ['pin', 'a', 'b'],
      pinIds: ['pin'],
      meters: new Map([['pin', mi(12)]]),
    };
    expect(demoteFarPins({ ...args, radiusMiles: 10 })).toEqual([
      'a',
      'b',
      'pin',
    ]);
    expect(demoteFarPins({ ...args, radiusMiles: 0 })).toBe(args.ordered);
  });

  it('never moves a crisis pin, even a far one', () => {
    const ordered = ['crisis', 'a', 'b'];
    expect(
      demoteFarPins({
        ...base,
        ordered,
        crisisIds: ['crisis'],
        pinIds: ['crisis'],
        meters: new Map([['crisis', mi(500)]]),
      }),
    ).toBe(ordered);
  });

  it('keeps crisis pins ahead of a demoted far pin', () => {
    expect(
      demoteFarPins({
        ...base,
        ordered: ['crisis', 'farpin', 'a', 'b'],
        crisisIds: ['crisis'],
        pinIds: ['farpin'],
        meters: new Map([['farpin', mi(90)]]),
      }),
    ).toEqual(['crisis', 'a', 'b', 'farpin']);
  });

  it('does not treat a pin with no map point as far', () => {
    const ordered = ['virtual', 'a', 'b'];
    expect(
      demoteFarPins({
        ...base,
        ordered,
        pinIds: ['virtual'],
        meters: new Map(),
      }),
    ).toBe(ordered);
  });

  it('puts several far pins after two near results, in their order', () => {
    expect(
      demoteFarPins({
        ...base,
        ordered: ['f1', 'near', 'f2', 'a', 'b'],
        pinIds: ['f1', 'near', 'f2'],
        meters: new Map([
          ['f1', mi(80)],
          ['near', mi(2)],
          ['f2', mi(60)],
        ]),
      }),
    ).toEqual(['near', 'a', 'f1', 'f2', 'b']);
  });
});

describe('foldPinsByService', () => {
  const keys: Record<string, string> = { a: 'S', b: 'S', c: 'S', d: 'T' };
  const keyOf = (id: string) => keys[id];

  it('keeps the first id of each service and ids with no key', () => {
    expect(foldPinsByService(['a', 'b', 'x', 'd', 'c'], keyOf)).toEqual([
      'a',
      'x',
      'd',
    ]);
  });

  it('never drops a kept id, and it still claims its service', () => {
    expect(foldPinsByService(['a', 'b', 'c'], keyOf, new Set(['b']))).toEqual([
      'a',
      'b',
    ]);
    expect(foldPinsByService(['a', 'c'], keyOf, new Set(['a']))).toEqual(['a']);
  });
});
