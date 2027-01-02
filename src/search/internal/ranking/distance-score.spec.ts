import {
  distanceLoss,
  orderByDistanceScore,
  similarMiles,
} from './distance-score';

type Row = {
  key: string;
  share: number;
  miles?: number;
  need?: boolean;
};

const rank = (
  rows: Row[],
  extra: { milesToSimilarServices?: number[]; cutShare?: number } = {},
) =>
  orderByDistanceScore({
    order: rows.map((r) => r.key),
    relevance: new Map(rows.map((r) => [r.key, r.share])),
    miles: new Map(rows.map((r) => [r.key, r.miles])),
    needKeys: new Set(rows.filter((r) => r.need !== false).map((r) => r.key)),
    ...extra,
  });
const kindAt = (miles: number) => Array<number>(20).fill(miles);

describe('distanceLoss', () => {
  it.each([2, 12, 50])(
    'is 0 at the place and grows with every mile (turning point %d miles)',
    (turn) => {
      const at = Array.from({ length: 3001 }, (_, i) =>
        distanceLoss(i / 5, turn),
      );
      expect(at[0]).toBe(0);
      at.slice(1).forEach((loss, i) => expect(loss).toBeGreaterThan(at[i]));
    },
  );
  it('is never flat: far away every turn costs the same amount', () => {
    const perTurn = (x: number) =>
      distanceLoss((x + 1) * 10, 10) - distanceLoss(x * 10, 10);
    expect(perTurn(8)).toBeGreaterThanOrEqual(0.1);
    expect(perTurn(60)).toBeCloseTo(0.1, 3);
  });
  it('costs little just outside and drops most around the turning point', () => {
    const perMile = (x: number) =>
      distanceLoss(x + 1, 20) - distanceLoss(x, 20);
    expect(distanceLoss(1, 20)).toBeLessThan(0.06);
    expect(perMile(15)).toBeGreaterThan(1.5 * perMile(5));
    expect(perMile(15)).toBeGreaterThan(2 * perMile(60));
  });
});

describe('turnMiles', () => {
  it('is the distance to the 20th nearest service, in any order', () => {
    const miles = Array.from({ length: 30 }, (_, i) => 30 - i);
    expect(similarMiles(miles)).toBe(20);
  });
  it('does not change when farther services join', () => {
    const miles = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(similarMiles([...miles, 80, 90, 300])).toBe(similarMiles(miles));
  });
  it('stays between 2 and 50 miles', () => {
    expect(similarMiles(kindAt(0))).toBe(2);
    expect(similarMiles(kindAt(300))).toBe(50);
  });
  it('uses the farthest service of a rare kind, and 50 miles with none', () => {
    expect(similarMiles([3, 12])).toBe(12);
    expect(similarMiles([])).toBe(50);
  });
});

describe('orderByDistanceScore', () => {
  it('ranks equal services by distance, also when all are far away', () => {
    const rows = [300, 120, 0, 60, 5].map((miles) => ({
      key: `${miles}`,
      share: 1,
      miles,
    }));
    expect(rank(rows, { milesToSimilarServices: kindAt(0) })).toEqual([
      '0',
      '5',
      '60',
      '120',
      '300',
    ]);
  });
  it('dense place: a service 6 miles out falls behind a less relevant one in town', () => {
    const rows = [
      { key: 'out', share: 0.96, miles: 5.6 },
      { key: 'in', share: 0.74, miles: 0 },
    ];
    expect(rank(rows, { milesToSimilarServices: kindAt(0) })).toEqual([
      'in',
      'out',
    ]);
  });
  it('thin place: the same 6 miles cost little', () => {
    const rows = [
      { key: 'out', share: 0.96, miles: 5.6 },
      { key: 'in', share: 0.74, miles: 0 },
    ];
    expect(rank(rows, { milesToSimilarServices: kindAt(60) })).toEqual([
      'out',
      'in',
    ]);
  });
  it.each([0, 60])(
    'a service in the place stays above an about equal one outside (kind at %d miles)',
    (kind) => {
      const rows = [
        { key: 'out', share: 1, miles: 5 },
        { key: 'in', share: 0.92, miles: 0 },
      ];
      expect(rank(rows, { milesToSimilarServices: kindAt(kind) })).toEqual([
        'in',
        'out',
      ]);
    },
  );
  it('a near service never passes one that is much more relevant, however far', () => {
    const rows = [
      { key: 'strongFar', share: 1, miles: 300 },
      { key: 'weakNear', share: 0.45, miles: 0 },
      { key: 'weakerNear', share: 0.3, miles: 0 },
    ];
    expect(rank(rows, { milesToSimilarServices: kindAt(0) })).toEqual([
      'strongFar',
      'weakNear',
      'weakerNear',
    ]);
  });
  it('one far, strong service does not disturb the distance order of the weaker ones after it', () => {
    const rows = [
      { key: 'strongFar', share: 1, miles: 300 },
      { key: 'weakMid', share: 0.45, miles: 40 },
      { key: 'weakNear', share: 0.4, miles: 0 },
    ];
    expect(rank(rows, { milesToSimilarServices: kindAt(0) })).toEqual([
      'strongFar',
      'weakNear',
      'weakMid',
    ]);
  });
  it('weak services added at the end of the list do not change the order above', () => {
    const rows = [
      { key: 'a', share: 1, miles: 30 },
      { key: 'b', share: 0.8, miles: 1 },
      { key: 'c', share: 0.55, miles: 0 },
      { key: 'd', share: 0.7, miles: 12 },
    ];
    const more = Array.from({ length: 200 }, (_, i) => ({
      key: `x${i}`,
      share: 0.1,
      miles: i % 7,
    }));
    const milesToSimilarServices = kindAt(4);
    expect(
      rank([...rows, ...more], { milesToSimilarServices }).slice(0, 4),
    ).toEqual(rank(rows, { milesToSimilarServices }));
  });
  it('a service with no map point ranks as one at the turning point', () => {
    const rows = [
      { key: 'far', share: 1, miles: 20 },
      { key: 'none', share: 1 },
      { key: 'near', share: 1, miles: 2 },
    ];
    expect(rank(rows, { milesToSimilarServices: kindAt(10) })).toEqual([
      'near',
      'none',
      'far',
    ]);
  });
  it('at the same place and relevance, a service without the clear need comes later', () => {
    const rows = [
      { key: 'other', share: 0.7, miles: 0, need: false },
      { key: 'kind', share: 0.7, miles: 0 },
      { key: 'top', share: 1, miles: 0 },
    ];
    expect(rank(rows, { milesToSimilarServices: kindAt(5) })).toEqual([
      'top',
      'kind',
      'other',
    ]);
  });
  it('map point in Seattle, food: the near Food Service Inspections row without the need tag stays behind the tagged ones (live scores of 2026-12-23)', () => {
    const rows = [
      { key: 'inspections', share: 0.6, miles: 0.5, need: false },
      { key: 'top', share: 1, miles: 1 },
      { key: 'kind1', share: 0.57, miles: 1 },
      { key: 'kind2', share: 0.63, miles: 1.2 },
    ];
    expect(rank(rows, { milesToSimilarServices: kindAt(0.5) })[3]).toBe(
      'inspections',
    );
  });
  it('stretches relevance from the cut, so a row at the cut cannot pass on distance', () => {
    const rows = [
      { key: 'far', share: 1, miles: 40 },
      { key: 'nearCut', share: 0.65, miles: 0 },
    ];
    expect(rank(rows, { milesToSimilarServices: kindAt(0) })).toEqual([
      'nearCut',
      'far',
    ]);
    expect(
      rank(rows, { milesToSimilarServices: kindAt(0), cutShare: 0.6 }),
    ).toEqual(['far', 'nearCut']);
  });
  it('reads the distances of the list when the kind distance is unknown', () => {
    const rows = [
      { key: 'far', share: 1, miles: 40 },
      { key: 'near', share: 0.9, miles: 1 },
    ];
    expect(rank(rows)).toEqual(['near', 'far']);
  });
  it('keeps the incoming order for ties', () => {
    const rows = [
      { key: 'x', share: 1 },
      { key: 'y', share: 1 },
    ];
    expect(rank(rows)).toEqual(['x', 'y']);
  });
});
