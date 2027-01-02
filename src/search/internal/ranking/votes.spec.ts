import { fuse, serviceVoteOf, weigh } from './votes';

const listOf = (...ids: string[]) => ({
  ids,
  scores: new Map(ids.map((id) => [id, 3])),
});
const plan = { textWeight: 0.25, cut: 'always' as const };

describe('weigh', () => {
  it('the text weight goes to the three text judges, the need weight to the need judge', () => {
    const lists = {
      need: listOf('n'),
      taxonomy: listOf('t'),
      vector: listOf('v'),
      keyword: listOf('k'),
      browse: listOf('b'),
    };
    expect(
      weigh(lists, plan, 4).map(({ ids, weight }) => [...ids, weight]),
    ).toEqual([
      ['b', 1],
      ['k', 0.25],
      ['v', 0.25],
      ['t', 0.25],
      ['n', 4],
    ]);
  });

  it('a judge with no list has no vote', () => {
    expect(weigh({ vector: listOf('v') }, plan, 1)).toHaveLength(1);
    expect(weigh({}, plan, 1)).toEqual([]);
  });

  it('only a plan that asks for it ties needs of equal score', () => {
    const lists = { need: listOf('far', 'near') };
    const tied = { ...plan, needWeight: 1, tieAwareNeeds: true };
    const scoresUnder = (p: typeof plan) =>
      new Set(fuse(weigh(lists, p, 1)).map(({ score }) => score)).size;
    expect(scoresUnder(tied)).toBe(1);
    expect(scoresUnder(plan)).toBe(2);
  });
});

describe('serviceVoteOf', () => {
  it('a service stands where its first copy stood, with the weight of that copy', () => {
    const keys = new Map([
      ['a1', 'a'],
      ['a2', 'a'],
      ['b1', 'b'],
    ]);
    const vote = {
      name: 'keyword' as const,
      ids: ['a2', 'b1', 'a1'],
      weight: 2,
      itemWeights: new Map([
        ['a2', 0.5],
        ['a1', 1],
      ]),
    };
    expect(serviceVoteOf(vote, keys)).toEqual({
      name: 'keyword',
      ids: ['a', 'b'],
      weight: 2,
      itemWeights: new Map([['a', 0.5]]),
      tieScores: undefined,
    });
  });
});
