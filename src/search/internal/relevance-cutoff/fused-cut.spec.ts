import {
  cutFused,
  floorByTopScore,
  keptCutShare,
  ListScores,
  scoredHits,
} from './fused-cut';

const idsOf = (n: number) => Array.from({ length: n }, (_, i) => `s${i}`);
const list = (
  entries: Record<string, number>,
  complete = true,
  floor = 0,
): ListScores => ({
  scores: new Map(Object.entries(entries)),
  complete,
  floor,
});

describe('cutFused', () => {
  it('keeps the first 20 ids even when they score zero', () => {
    const ids = idsOf(40);
    const keyword = list({ s30: 10 });
    const { kept } = cutFused({ ids, keyword, vectorWeight: 100 });
    expect(kept.slice(0, 20)).toEqual(ids.slice(0, 20));
  });

  it('cuts a weak tail below the threshold', () => {
    const ids = idsOf(60);
    const scores: Record<string, number> = {};
    ids.forEach((id, i) => {
      scores[id] = i < 30 ? 10 : 1;
    });
    const { kept, cutoff } = cutFused({
      ids,
      keyword: list(scores),
      vectorWeight: 100,
    });
    expect(kept).toEqual(ids.slice(0, 30));
    expect(cutoff).toEqual({
      applied: true,
      reason: null,
      kept: 30,
      matched_before_cutoff: 60,
      cutoff_score: 2,
      candidates_examined: 60,
    });
  });

  it('imputes the floor for a missing id when the list is not complete', () => {
    const ids = idsOf(30);
    const scores: Record<string, number> = {};
    ids.slice(0, 25).forEach((id) => {
      scores[id] = 10;
    });
    const { kept } = cutFused({
      ids,
      keyword: list(scores, false, 9),
      vectorWeight: 100,
    });
    expect(kept).toEqual(ids);
  });

  it('imputes zero for a missing id when the list is complete', () => {
    const ids = idsOf(30);
    const scores: Record<string, number> = {};
    ids.slice(0, 25).forEach((id) => {
      scores[id] = 10;
    });
    const { kept, cutoff } = cutFused({
      ids,
      keyword: list(scores, true, 9),
      vectorWeight: 100,
    });
    expect(kept).toEqual(ids.slice(0, 25));
    expect(cutoff.applied).toBe(true);
  });

  it('works with the keyword list missing', () => {
    const ids = idsOf(40);
    const scores: Record<string, number> = {};
    ids.forEach((id, i) => {
      scores[id] = i < 25 ? 0.5 : 0.01;
    });
    const { kept } = cutFused({
      ids,
      vector: list(scores),
      vectorWeight: 100,
    });
    expect(kept).toEqual(ids.slice(0, 25));
  });

  it('works with the vector list missing', () => {
    const ids = idsOf(40);
    const scores: Record<string, number> = {};
    ids.forEach((id, i) => {
      scores[id] = i < 25 ? 10 : 0.1;
    });
    const { kept } = cutFused({
      ids,
      keyword: list(scores),
      vectorWeight: 100,
    });
    expect(kept).toEqual(ids.slice(0, 25));
  });

  it('cuts nothing when both lists are missing', () => {
    const ids = idsOf(40);
    const { kept, cutoff } = cutFused({ ids, vectorWeight: 100 });
    expect(kept).toEqual(ids);
    expect(cutoff).toEqual({
      applied: false,
      reason: 'no_elbow',
      kept: 40,
      matched_before_cutoff: 40,
      cutoff_score: null,
      candidates_examined: 40,
    });
  });

  it('reports below_min_keep for 20 ids or fewer', () => {
    const ids = idsOf(20);
    const { kept, cutoff } = cutFused({
      ids,
      keyword: list({ s0: 5 }),
      vectorWeight: 100,
    });
    expect(kept).toEqual(ids);
    expect(cutoff).toEqual({
      applied: false,
      reason: 'below_min_keep',
      kept: 20,
      matched_before_cutoff: 20,
      cutoff_score: null,
      candidates_examined: 20,
    });
  });

  it('keeps ids that tie with the threshold', () => {
    const ids = idsOf(30);
    const scores: Record<string, number> = {};
    ids.forEach((id, i) => {
      scores[id] = i < 20 ? 10 : i < 25 ? 2 : 1;
    });
    const { kept, cutoff } = cutFused({
      ids,
      keyword: list(scores),
      vectorWeight: 100,
    });
    expect(kept).toEqual(ids.slice(0, 25));
    expect(cutoff.cutoff_score).toBe(2);
  });

  it('keeps the fused order and does not re-sort by score', () => {
    const ids = idsOf(30);
    const scores: Record<string, number> = {};
    ids.forEach((id, i) => {
      scores[id] = i + 1;
    });
    const { kept } = cutFused({
      ids,
      keyword: list(scores),
      vectorWeight: 100,
    });
    expect(kept).toEqual(ids);
  });

  it('adds the vector score at the vector weight', () => {
    const ids = idsOf(30);
    const keyword: Record<string, number> = {};
    const vector: Record<string, number> = {};
    ids.forEach((id, i) => {
      keyword[id] = 1;
      vector[id] = i < 25 ? 1 : 0;
    });
    const { kept } = cutFused({
      ids,
      keyword: list(keyword),
      vector: list(vector),
      vectorWeight: 100,
    });
    expect(kept).toEqual(ids.slice(0, 25));
  });
});

describe('cutFused fraction and floor', () => {
  const scores = (ids: string[], strong: number) =>
    Object.fromEntries(ids.map((id, i) => [id, i < strong ? 10 : 4]));

  it('a higher fraction cuts what the default fraction keeps', () => {
    const ids = idsOf(60);
    const keyword = list(scores(ids, 30));
    expect(cutFused({ ids, keyword, vectorWeight: 100 }).kept).toHaveLength(60);
    const strict = cutFused({ ids, keyword, vectorWeight: 100, fraction: 0.5 });
    expect(strict.kept).toEqual(ids.slice(0, 30));
    expect(strict.cutoff.cutoff_score).toBe(5);
  });

  it('a smaller floor cuts where a larger floor still keeps the weak rows', () => {
    const ids = idsOf(40);
    const keyword = list(scores(ids, 15));
    const base = { ids, keyword, vectorWeight: 100, fraction: 0.5 };
    expect(cutFused({ ...base, floor: 20 }).kept).toHaveLength(40);
    expect(cutFused({ ...base, floor: 10 }).kept).toEqual(ids.slice(0, 15));
  });

  it('with 10 ids or fewer and floor 10 nothing is cut', () => {
    const ids = idsOf(10);
    const { cutoff } = cutFused({
      ids,
      keyword: list({ s0: 10 }),
      vectorWeight: 100,
      floor: 10,
    });
    expect(cutoff.reason).toBe('below_min_keep');
  });
});

describe('scoredHits', () => {
  it('drops hits with a missing or non-finite score and takes the floor from the rest', () => {
    const scores = scoredHits(
      [
        { _id: 'a', _score: 5 },
        { _id: 'b', _score: null },
        { _id: 'c', _score: Number.NaN },
        { _id: 'd', _score: 2 },
        { _score: 1 },
      ],
      100,
    );
    expect([...scores.scores.keys()]).toEqual(['a', 'd']);
    expect(scores.floor).toBe(2);
    expect(scores.complete).toBe(true);
  });

  it('marks a timed-out or partial list as not complete', () => {
    const scores = scoredHits([{ _id: 'a', _score: 5 }], 100, true);
    expect(scores.complete).toBe(false);
  });

  it('marks a list that filled its size as not complete', () => {
    const hits = Array.from({ length: 3 }, (_, i) => ({
      _id: `h${i}`,
      _score: 3 - i,
    }));
    expect(scoredHits(hits, 3).complete).toBe(false);
  });
});

describe('keptCutShare', () => {
  const ids = idsOf(60);
  const shares = new Map(ids.map((id, i) => [id, 1 - i / 100]));
  it('is the lowest relevance share among the rows the cut keeps', () => {
    const scores: Record<string, number> = {};
    ids.forEach((id, i) => {
      scores[id] = i < 30 ? 10 : 1;
    });
    expect(
      keptCutShare({ ids, shares, keyword: list(scores), vectorWeight: 100 }),
    ).toBeCloseTo(0.71);
  });
  it('is 0 when the cut removes nothing', () => {
    expect(keptCutShare({ ids: idsOf(10), shares, vectorWeight: 100 })).toBe(0);
  });
});

describe('floorByTopScore', () => {
  const ids = (n: number, prefix: string) =>
    Array.from({ length: n }, (_, i) => `${prefix}${i}`);

  it('keeps the 3 strong hits and drops 97 weak ones', () => {
    const strong = ids(3, 's');
    const weak = ids(97, 'w');
    const scores = new Map<string, number>([
      ...strong.map((id) => [id, 0.04] as const),
      ...weak.map((id) => [id, 0.01] as const),
    ]);
    const kept = floorByTopScore({
      ids: [...weak, ...strong],
      scores,
      fraction: 0.4,
    });
    expect(kept).toEqual(strong);
  });

  it('keeps the input order of the kept ids', () => {
    const scores = new Map([
      ['a', 0.01],
      ['b', 0.05],
      ['c', 0.03],
    ]);
    expect(
      floorByTopScore({ ids: ['a', 'b', 'c'], scores, fraction: 0.4 }),
    ).toEqual(['b', 'c']);
  });

  it('keeps everything when no score is known', () => {
    expect(
      floorByTopScore({ ids: ['a', 'b'], scores: new Map(), fraction: 0.4 }),
    ).toEqual(['a', 'b']);
  });

  it('drops an id with no score once a top score exists', () => {
    const scores = new Map([['a', 0.05]]);
    expect(floorByTopScore({ ids: ['a', 'b'], scores, fraction: 0.4 })).toEqual(
      ['a'],
    );
  });
});
