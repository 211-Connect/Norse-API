import {
  KEPT_TOP_COUNT,
  highestPerService,
  cutTo,
  ListScores,
  lowestShareKept,
  scoredHits,
  serviceScores,
} from './fused-cut';

const listOf = (
  scores: Record<string, number>,
  complete = true,
): ListScores => ({
  scores: new Map(Object.entries(scores)),
  complete,
  floor: Math.min(...Object.values(scores), 1),
});
const noMarks = { need: new Set(''), topic: new Set(''), word: new Set('') };
const ids = (n: number) => Array.from({ length: n }, (_, i) => `s${i}`);
const none: ReadonlySet<string> = new Set();

describe('scoredHits', () => {
  const hit = (_id: string, _score?: number | null) => ({ _id, _score });

  it('drops hits with a missing or non-finite score and takes the floor from the rest', () => {
    const list = scoredHits(
      [hit('a', 5), hit('b', null), hit('c', NaN), hit('d', 2)],
      100,
    );
    expect([...list.scores]).toEqual([
      ['a', 5],
      ['d', 2],
    ]);
    expect(list.floor).toBe(2);
  });

  it.each([
    ['a short list', 1, 2, false, true],
    ['a list that filled its size', 2, 2, false, false],
    ['a partial list', 1, 2, true, false],
    ['an empty list', 0, 2, false, true],
  ])('%s', (_name, hits, size, partial, complete) => {
    const rows = ids(hits).map((id) => hit(id, 1));
    expect(scoredHits(rows, size, partial).complete).toBe(complete);
  });
});

describe('bestPerService', () => {
  it('gives a service the score of its best location', () => {
    const keys = new Map([
      ['a1', 'A'],
      ['a2', 'A'],
      ['b1', 'B'],
    ]);
    const list = highestPerService(listOf({ a1: 1, a2: 3, b1: 2 }), keys);
    expect([...list.scores]).toEqual([
      ['A', 3],
      ['B', 2],
    ]);
  });
});

describe('serviceScores', () => {
  it('adds the marks to the share of the best closeness', () => {
    const scores = serviceScores({
      keys: ['a', 'b', 'c'],
      closeness: listOf({ a: 0.8, b: 0.6, c: 0.4 }),
      marked: {
        need: new Set(['b']),
        topic: new Set(['b', 'c']),
        word: new Set(['c']),
      },
    });
    expect(scores.get('a')).toBeCloseTo(1);
    expect(scores.get('b')).toBeCloseTo(0.75 + 0.15 + 0.1);
    expect(scores.get('c')).toBeCloseTo(0.5 + 0.1 + 0.03);
  });

  it.each([
    ['a complete list gives an absent service 0', true, 0],
    ['a full list gives an absent service its lowest closeness', false, 0.5],
  ])('%s', (_name, complete, expected) => {
    const scores = serviceScores({
      keys: ['absent'],
      closeness: listOf({ a: 0.8, b: 0.4 }, complete),
      marked: noMarks,
    });
    expect(scores.get('absent')).toBeCloseTo(expected);
  });

  it('an empty list gives every service only its marks', () => {
    const scores = serviceScores({
      keys: ['a', 'b'],
      closeness: scoredHits([], 100),
      marked: { ...noMarks, need: new Set(['a']) },
    });
    expect([...scores.values()]).toEqual([0.15, 0]);
  });
});

describe('cutTo', () => {
  const order = ids(700);
  const scoresOf = (score: (i: number) => number) =>
    new Map(order.map((id, i) => [id, score(i)]));
  const shareFalling = scoresOf((i) => 1 - i / 1000);

  it.each([
    ['best', 41],
    ['all', 121],
    ['uncut', 100],
  ] as const)('%s follows its row of the table', (row, kept) => {
    expect(
      cutTo(row, { order, scores: shareFalling, alwaysKeep: none }),
    ).toEqual(order.slice(0, kept));
  });

  it.each([
    ['best', 500],
    ['all', 700],
    ['uncut', 100],
  ] as const)('%s stops at its size when everything matches', (row, kept) => {
    const scores = scoresOf(() => 1);
    expect(cutTo(row, { order, scores, alwaysKeep: none })).toHaveLength(kept);
  });

  it('keeps the first services when no score reaches the line', () => {
    const scores = scoresOf(() => 0);
    expect(cutTo('best', { order, scores, alwaysKeep: none })).toEqual(
      order.slice(0, KEPT_TOP_COUNT),
    );
  });

  it('keeps a held service in its place', () => {
    const scores = scoresOf(() => 0);
    const kept = cutTo('best', {
      order,
      scores,
      alwaysKeep: new Set(['s300']),
    });
    expect(kept).toEqual([...order.slice(0, KEPT_TOP_COUNT), 's300']);
  });
});

describe('lowestShareKept', () => {
  const relevance = new Map([
    ['a', 4],
    ['b', 3],
    ['c', 1],
  ]);

  it('is the lowest share of the best relevance among the kept', () => {
    expect(
      lowestShareKept(['a', 'b', 'c'], relevance, new Set(['a', 'b'])),
    ).toBe(0.75);
  });

  it('is 0 when nothing is cut', () => {
    expect(lowestShareKept(['a'], relevance, new Set(['a']))).toBe(0);
  });
});
