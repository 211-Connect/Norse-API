import {
  densityScaleMiles,
  distanceScore,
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
  it('scales the distance term of an unrelated row by its relevance share', () => {
    const args = {
      ...withFillers({ relevantFar: 1, unrelatedNear: 0.2 }, [
        ['relevantFar', 40],
        ['unrelatedNear', 0.5],
      ]),
      weight: 2,
    };
    const guarded = orderByDistanceScore({ ...args, guard: true });
    const plain = orderByDistanceScore({ ...args, guard: false });
    expect(guarded.indexOf('relevantFar')).toBeLessThan(
      guarded.indexOf('unrelatedNear'),
    );
    expect(plain.indexOf('unrelatedNear')).toBeLessThan(
      plain.indexOf('relevantFar'),
    );
  });
  it('gives a need-list row the full distance term even with low relevance', () => {
    const args = {
      ...withFillers({ top: 1, needNear: 0.2 }, [
        ['top', 40],
        ['needNear', 0.5],
      ]),
      weight: 2,
    };
    const without = orderByDistanceScore(args);
    const withNeed = orderByDistanceScore({
      ...args,
      needKeys: new Set(['needNear']),
    });
    expect(withNeed.indexOf('needNear')).toBeLessThan(
      without.indexOf('needNear'),
    );
    expect(withNeed.indexOf('needNear')).toBeLessThan(withNeed.indexOf('top'));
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
