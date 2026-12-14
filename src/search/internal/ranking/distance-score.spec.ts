import {
  densityScaleMiles,
  distanceScore,
  FUSION_DISTANCE_WEIGHT_EXACT,
  FUSION_DISTANCE_WEIGHT_REGION,
  orderByDistanceScore,
} from './distance-score';

const rel = (entries: Record<string, number>) =>
  new Map(Object.entries(entries));

describe('densityScaleMiles', () => {
  it('uses 4 x the miles to the 5th nearest service', () => {
    expect(densityScaleMiles([1, 2, 3, 4, 5, 9, 20])).toBe(20);
  });
  it('clips the 5th nearest distance to 0.5-50 miles and the scale to 1 mile at least', () => {
    expect(densityScaleMiles([0.1, 0.1, 0.1, 0.1, 0.1])).toBe(2);
    expect(densityScaleMiles([80, 90, 100, 110, 120])).toBe(200);
    expect(densityScaleMiles([])).toBe(2);
  });
  it('uses the farthest known distance when fewer than 5 services have a point', () => {
    expect(densityScaleMiles([1, 3])).toBe(12);
  });
});

describe('distanceScore', () => {
  it('is 1 at 0 miles and decays with exp(-miles / scale)', () => {
    expect(distanceScore(0, 10)).toBe(1);
    expect(distanceScore(10, 10)).toBeCloseTo(Math.exp(-1));
  });
});

describe('orderByDistanceScore', () => {
  const near5 = [1, 2, 3, 4, 5];
  it('ranks a near service above a far one of equal relevance (rural 1 mi vs 30 mi)', () => {
    const miles = new Map<string, number | undefined>([
      ['far', 30],
      ['near', 1],
      ['a', 2],
      ['b', 3],
      ['c', 4],
      ['d', 5],
    ]);
    const order = orderByDistanceScore({
      order: ['far', 'near', 'a', 'b', 'c', 'd'],
      relevance: rel({ far: 1, near: 1, a: 1, b: 1, c: 1, d: 1 }),
      miles,
      weight: 0.5,
    });
    expect(order[0]).toBe('near');
    expect(order[order.length - 1]).toBe('far');
  });
  const fillers = near5.map((d, i) => [`n${i}`, d] as [string, number]);
  const withFillers = (
    rows: Record<string, number>,
    dist: [string, number][],
  ) => ({
    order: [...Object.keys(rows), ...fillers.map(([k]) => k)],
    relevance: rel({
      ...rows,
      ...Object.fromEntries(fillers.map(([k]) => [k, 0.5])),
    }),
    miles: new Map<string, number | undefined>([...dist, ...fillers]),
  });
  it('keeps a strong far match above a weak near one', () => {
    const order = orderByDistanceScore({
      ...withFillers({ strong: 1, weak: 0.1 }, [
        ['strong', 20],
        ['weak', 0.5],
      ]),
      weight: 0.5,
    });
    expect(order.indexOf('strong')).toBeLessThan(order.indexOf('weak'));
  });
  const fillerRows = fillers.map(([key, d]) => ({ key, share: 0.5, miles: d }));
  const order = (
    rows: { key: string; share: number; miles: number }[],
    extra: { needKeys?: string[]; cutShare?: number } = {},
  ) =>
    orderByDistanceScore({
      order: rows.map((r) => r.key),
      relevance: rel(Object.fromEntries(rows.map((r) => [r.key, r.share]))),
      miles: new Map<string, number | undefined>(
        rows.map((r) => [r.key, r.miles]),
      ),
      weight: FUSION_DISTANCE_WEIGHT_EXACT,
      ...(extra.needKeys && { needKeys: new Set(extra.needKeys) }),
      ...(extra.cutShare !== undefined && { cutShare: extra.cutShare }),
    });
  const farTop = { key: 'farTop', share: 1, miles: 40 };
  const nearMid = { key: 'nearMid', share: 0.6, miles: 0.5 };
  it('uses weight 0.5 for an exact place and for a typed region', () => {
    expect(FUSION_DISTANCE_WEIGHT_EXACT).toBe(0.5);
    expect(FUSION_DISTANCE_WEIGHT_REGION).toBe(0.5);
  });
  it('typed town: services inside the town outrank a somewhat stronger one outside it', () => {
    const inTown = ['town1', 'town2', 'town3', 'town4', 'town5'];
    const keys = ['outside', ...inTown];
    const ranked = orderByDistanceScore({
      order: keys,
      relevance: rel(
        Object.fromEntries(keys.map((k) => [k, k === 'outside' ? 1 : 0.75])),
      ),
      miles: new Map(keys.map((k) => [k, k === 'outside' ? 4 : 0])),
      weight: FUSION_DISTANCE_WEIGHT_REGION,
    });
    expect(ranked.slice(0, 3)).toEqual(inTown.slice(0, 3));
  });
  it('S2: stretches relevance from the cut share, so a row just above the cut gets none of it', () => {
    const rows = [farTop, nearMid, ...fillerRows];
    const needKeys = rows.map((r) => r.key);
    const lowCut = order(rows, { needKeys, cutShare: 0 });
    const highCut = order(rows, { needKeys, cutShare: 0.5 });
    expect(lowCut.indexOf('nearMid')).toBeLessThan(lowCut.indexOf('farTop'));
    expect(highCut.indexOf('farTop')).toBeLessThan(highCut.indexOf('nearMid'));
  });
  it('S2: a row below the cut share ranks under a row above it at equal distance', () => {
    const rows = [
      { key: 'top', share: 1, miles: 5 },
      { key: 'belowCut', share: 0.1, miles: 0.5 },
      { key: 'atCut', share: 0.7, miles: 0.5 },
      ...fillerRows,
    ];
    const result = order(rows, {
      needKeys: rows.map((r) => r.key),
      cutShare: 0.4,
    });
    expect(result.indexOf('belowCut')).toBeGreaterThan(result.indexOf('atCut'));
  });
  const nearWeak = { key: 'nearWeak', share: 0.8, miles: 0.5 };
  const farStrong = { key: 'farStrong', share: 0.95, miles: 10 };
  it('guard A: with a clear need, a row outside the need list gets its distance term scaled by relevance', () => {
    const rows = [nearWeak, farStrong, ...fillerRows];
    const guarded = order(rows, {
      needKeys: ['farStrong', ...fillers.map(([k]) => k)],
    });
    expect(guarded.indexOf('farStrong')).toBeLessThan(
      guarded.indexOf('nearWeak'),
    );
    const listed = order(rows, {
      needKeys: ['nearWeak', 'farStrong', ...fillers.map(([k]) => k)],
    });
    expect(listed.indexOf('nearWeak')).toBeLessThan(
      listed.indexOf('farStrong'),
    );
  });
  it('guard A: with no clear need every row gets the distance term scaled by relevance', () => {
    const result = order([nearWeak, farStrong, ...fillerRows]);
    expect(result.indexOf('farStrong')).toBeLessThan(
      result.indexOf('nearWeak'),
    );
  });
  it("Seattle 'food': a near Food Service Inspections row without the need tag stays out of the top 5", () => {
    const pantries = [
      { key: 'p1', share: 1, miles: 1.2 },
      { key: 'p2', share: 0.975, miles: 1.7 },
      { key: 'p5', share: 0.975, miles: 3 },
      { key: 'p3', share: 0.95, miles: 5.9 },
      { key: 'p4', share: 0.925, miles: 6 },
      { key: 'p6', share: 0.95, miles: 8 },
    ];
    const inspections = { key: 'inspections', share: 0.875, miles: 0.2 };
    const result = order([inspections, ...pantries], {
      needKeys: pantries.map((r) => r.key),
      cutShare: 0.17,
    });
    expect(result.indexOf('inspections')).toBeGreaterThan(4);
  });
  it('keeps an unrelated near row below a relevant far row', () => {
    const order = orderByDistanceScore({
      ...withFillers({ relevantFar: 1, unrelatedNear: 0.1 }, [
        ['relevantFar', 40],
        ['unrelatedNear', 0.5],
      ]),
      weight: FUSION_DISTANCE_WEIGHT_EXACT,
    });
    expect(order.indexOf('relevantFar')).toBeLessThan(
      order.indexOf('unrelatedNear'),
    );
  });
  it('keeps a row with no relevance last however near it is', () => {
    const order = orderByDistanceScore({
      ...withFillers({ zero: 0 }, [['zero', 0]]),
      weight: FUSION_DISTANCE_WEIGHT_EXACT,
    });
    expect(order[order.length - 1]).toBe('zero');
  });
  it('gives a row with no point half the distance term and keeps relevance order for ties', () => {
    const order = orderByDistanceScore({
      order: ['x', 'y'],
      relevance: rel({ x: 1, y: 1 }),
      miles: new Map(),
      weight: 0.5,
    });
    expect(order).toEqual(['x', 'y']);
  });
});
