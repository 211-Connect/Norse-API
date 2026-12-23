import { scoredHits } from './fused-cut';
import {
  JUDGE_LIMIT,
  MEANING_PAGE,
  isCutShort,
  readMeaningRows,
  rowCloseness,
  scoreWithoutCloseness,
  withCloseness,
  withRowCloseness,
} from './judge-depth';

const LINE = 0.88;

const meaningOf = (closeness: number[]) => {
  const froms: number[] = [];
  const fetchPage = async (from: number) => {
    froms.push(from);
    return {
      hits: closeness
        .slice(from, from + MEANING_PAGE)
        .map((score, i) => ({ _id: `m${from + i}`, _score: score })),
      partial: false,
    };
  };
  return { froms, fetchPage };
};

const rows = (count: number, score: (i: number) => number) =>
  Array.from({ length: count }, (_, i) => score(i));

describe('readMeaningRows', () => {
  it('stops after a short page, and the list is complete', async () => {
    const index = meaningOf(rows(300, () => 0.6));
    const read = await readMeaningRows(index.fetchPage, LINE);
    expect(index.froms).toEqual([0]);
    expect(scoredHits(read.hits, read.size).complete).toBe(true);
    expect(read.cutShort).toBe(false);
  });

  it('stops at a full page whose last row is under the line', async () => {
    const index = meaningOf(rows(3000, (i) => (i < 900 ? 0.6 : 0.5)));
    const read = await readMeaningRows(index.fetchPage, LINE);
    expect(index.froms).toEqual([0]);
    expect(read.hits).toHaveLength(MEANING_PAGE);
    expect(scoredHits(read.hits, read.size).complete).toBe(false);
  });

  it('reads on while the last row is at or above the line of the best row', async () => {
    const index = meaningOf(
      rows(5000, (i) => (i < 2000 ? 0.6 : i < 2500 ? 0.55 : 0.4)),
    );
    const read = await readMeaningRows(index.fetchPage, LINE);
    expect(index.froms).toEqual([0, 1000, 2000]);
    expect(read.hits).toHaveLength(3000);
  });

  it('counts as cut short at the limit', async () => {
    const index = meaningOf(rows(JUDGE_LIMIT + 500, () => 0.6));
    const read = await readMeaningRows(index.fetchPage, LINE);
    expect(index.froms).toHaveLength(JUDGE_LIMIT / MEANING_PAGE);
    expect(read.cutShort).toBe(true);
    expect(scoredHits(read.hits, read.size).complete).toBe(false);
  });

  it('stops at a partial page and says so', async () => {
    let calls = 0;
    const read = await readMeaningRows(async () => {
      calls += 1;
      return {
        hits: rows(MEANING_PAGE, () => 0.6).map((s, i) => ({
          _id: `${calls}-${i}`,
          _score: s,
        })),
        partial: true,
      };
    }, LINE);
    expect(calls).toBe(1);
    expect(read.partial).toBe(true);
  });
});

describe('isCutShort', () => {
  it('is true only when a judge returns the limit', () => {
    expect(isCutShort(JUDGE_LIMIT - 1)).toBe(false);
    expect(isCutShort(JUDGE_LIMIT)).toBe(true);
  });
});

describe('withCloseness', () => {
  const judge = {
    bool: { should: [{ term: { a: 1 } }], minimum_should_match: 1 },
  };

  it('adds the clause beside the query, so it matches nothing more', () => {
    const query = withCloseness(judge, [1, 0]);
    expect(query.bool!.must).toEqual([judge]);
    expect(query.bool!.should).toEqual([
      {
        script_score: {
          _name: 'closeness',
          query: { match_all: {} },
          script: {
            source:
              "0.000001 * Math.max(0, cosineSimilarity(params.qv, 'embedding'))",
            params: { qv: [1, 0] },
          },
        },
      },
    ]);
  });

  it('leaves the query as it is without a query vector', () => {
    expect(withCloseness(judge, undefined)).toBe(judge);
  });
});

describe('rowCloseness', () => {
  it('reads the closeness of each row that carries the clause', () => {
    const rows = rowCloseness([
      { _id: 'c', matched_queries: { closeness: 0.41e-6 } },
      { _id: 'd', matched_queries: ['closeness'] },
      { _id: 'e' },
    ]);
    expect([...rows.keys()]).toEqual(['c']);
    expect(rows.get('c')).toBeCloseTo(0.41, 6);
  });
});

describe('scoreWithoutCloseness', () => {
  it('gives two rows of one weight one score', () => {
    const row = (closeness: number) =>
      scoreWithoutCloseness({
        _score: Math.fround(4.5 + closeness),
        matched_queries: { 'w.N-1': 4.5, closeness },
      })._score;
    expect(row(0.9e-6)).toBe(4.5);
    expect(row(0.1e-6)).toBe(4.5);
  });
});

describe('withRowCloseness', () => {
  const meaning = scoredHits(
    [
      { _id: 'a', _score: 0.6 },
      { _id: 'b', _score: 0.5 },
    ],
    2,
  );

  it('adds rows the meaning judge does not hold and keeps its own', () => {
    const list = withRowCloseness(meaning, [
      new Map([
        ['a', 0.59],
        ['c', 0.41],
      ]),
      undefined,
    ]);
    expect([...list.scores]).toEqual([
      ['a', 0.6],
      ['b', 0.5],
      ['c', 0.41],
    ]);
    expect(list.floor).toBe(0.5);
    expect(list.complete).toBe(false);
  });
});
