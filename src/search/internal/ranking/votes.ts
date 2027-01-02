import type { FusionPlan } from './fusion-plan';
import { reciprocalRankFusionScored } from './rank-fusion';
import { toServiceItemWeights, toServiceList } from './service-dedupe';

/** The usual damping constant of reciprocal rank fusion (ISS-2766). */
export const RRF_K = 60;

type Scores = ReadonlyMap<string, number>;

type JudgeList = { ids: string[]; itemWeights?: Scores; scores: Scores };

/** The ordered hits of one judge, and how much they count. */
export type Vote = {
  ids: string[];
  weight: number;
  /** What one hit counts inside its list; 1 when absent. */
  itemWeights?: Scores;
  /** Hits with an equal score share a rank. */
  tieScores?: Scores;
};

/** The lists that came back, each with its weight. A failed judge has no vote. */
export function weigh<T extends JudgeList>(
  lists: Partial<
    Record<'browse' | 'keyword' | 'vector' | 'taxonomy' | 'need', T>
  >,
  plan: FusionPlan,
  usualNeedWeight: number,
): Vote[] {
  const meaningWeight = plan.meaningWeight ?? plan.textWeight;
  const rows: [T | undefined, number, Scores?][] = [
    [lists.browse, 1],
    [lists.keyword, plan.textWeight],
    [lists.vector, meaningWeight],
    [lists.taxonomy, meaningWeight],
    [
      lists.need,
      plan.needWeight ?? usualNeedWeight,
      plan.tieAwareNeeds ? lists.need?.scores : undefined,
    ],
  ];
  return rows.flatMap(([list, weight, tieScores]) =>
    list
      ? [{ ids: list.ids, weight, itemWeights: list.itemWeights, tieScores }]
      : [],
  );
}

/** One order from all votes. */
export const fuse = (votes: Vote[]): { id: string; score: number }[] =>
  reciprocalRankFusionScored(
    votes.map(({ ids }) => ids),
    RRF_K,
    votes.map(({ weight }) => weight),
    votes.map(({ itemWeights }) => itemWeights),
    votes.map(({ tieScores }) => tieScores),
  );

/** The same vote on services: each service stands where its first copy stood. */
export const serviceVoteOf = (
  { ids, weight, itemWeights, tieScores }: Vote,
  keys: ReadonlyMap<string, string>,
): Vote => ({
  ids: toServiceList(ids, keys),
  weight,
  itemWeights: toServiceItemWeights(ids, keys, itemWeights),
  tieScores: toServiceItemWeights(ids, keys, tieScores),
});
