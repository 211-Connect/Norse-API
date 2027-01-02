/**
 * Reciprocal rank fusion (Cormack et al., 2009). Each list votes for an id
 * with 1 / (k + rank), where rank is the 1-based position of the id's first
 * occurrence in that list. The votes add up.
 *
 * Each list can carry a weight (default 1) and a per-id item weight (default 1):
 * the vote is weight * itemWeight / (k + rank).
 *
 * A list can carry tie scores (id to raw score). Ids with equal adjacent
 * scores then share the rank of the first id of their run.
 *
 * Order: score descending. A tie goes to the id with the smaller best rank,
 * then to the id whose best rank sits in the earlier list, then to the id
 * string in ascending order.
 */
const SCORE_EPSILON = 1e-12;

const itemWeightOf = (
  itemMap: ReadonlyMap<string, number> | undefined,
  id: string,
): number => {
  const w = itemMap?.get(id) ?? 1;
  return Number.isFinite(w) && w > 0 ? w : 0;
};

export type FusionVote = {
  id: string;
  list: number;
  rank: number;
  weight: number;
  item_weight: number;
  points: number;
};

export function reciprocalRankFusion(
  lists: readonly (readonly string[])[],
  k: number,
  weights?: readonly number[],
  itemWeights?: readonly (ReadonlyMap<string, number> | undefined)[],
): string[] {
  return reciprocalRankFusionScored(lists, k, weights, itemWeights).map(
    (e) => e.id,
  );
}

export function reciprocalRankFusionScored(
  lists: readonly (readonly string[])[],
  k: number,
  weights?: readonly number[],
  itemWeights?: readonly (ReadonlyMap<string, number> | undefined)[],
  tieScores?: readonly (ReadonlyMap<string, number> | undefined)[],
  onVote?: (vote: FusionVote) => void,
): { id: string; score: number }[] {
  if (weights !== undefined && weights.length !== lists.length) {
    throw new Error('weights must match lists');
  }
  if (itemWeights !== undefined && itemWeights.length !== lists.length) {
    throw new Error('itemWeights must match lists');
  }
  if (tieScores !== undefined && tieScores.length !== lists.length) {
    throw new Error('tieScores must match lists');
  }
  const entries = new Map<
    string,
    { score: number; bestRank: number; bestList: number }
  >();

  lists.forEach((list, listIndex) => {
    const weight = weights?.[listIndex] ?? 1;
    const itemMap = itemWeights?.[listIndex];
    const tieMap = tieScores?.[listIndex];
    const seen = new Set<string>();
    let runScore: number | undefined;
    let runRank = 0;
    list.forEach((id, i) => {
      if (seen.has(id)) return;
      seen.add(id);
      const score = tieMap?.get(id);
      if (
        score === undefined ||
        runScore === undefined ||
        Math.abs(score - runScore) > SCORE_EPSILON
      ) {
        runRank = i + 1;
      }
      runScore = score;
      const rank = tieMap ? runRank : i + 1;
      const itemWeight = itemWeightOf(itemMap, id);
      const vote = (weight * itemWeight) / (k + rank);
      onVote?.({
        id,
        list: listIndex,
        rank,
        weight,
        item_weight: itemWeight,
        points: vote,
      });
      const entry = entries.get(id);
      if (!entry) {
        entries.set(id, {
          score: vote,
          bestRank: rank,
          bestList: listIndex,
        });
        return;
      }
      entry.score += vote;
      // Lists are walked in order, so an equal rank never replaces an
      // earlier list.
      if (rank < entry.bestRank) {
        entry.bestRank = rank;
        entry.bestList = listIndex;
      }
    });
  });

  return [...entries.entries()]
    .sort(([idA, a], [idB, b]) => {
      if (Math.abs(a.score - b.score) > SCORE_EPSILON) return b.score - a.score;
      if (a.bestRank !== b.bestRank) return a.bestRank - b.bestRank;
      if (a.bestList !== b.bestList) return a.bestList - b.bestList;
      return idA < idB ? -1 : idA > idB ? 1 : 0;
    })
    .map(([id, entry]) => ({ id, score: entry.score }));
}
