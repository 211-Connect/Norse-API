import type { RelevanceCutoffDto } from '../../dto/search-response.dto';

export const FUSED_CUT_FLOOR = 20;
export const FUSED_CUT_FRACTION = 0.2;

export interface ListScores {
  scores: ReadonlyMap<string, number>;
  complete: boolean;
  floor: number;
}

export interface FusedCutScores {
  keyword: ListScores;
  vector: ListScores;
}

export const NO_LEXICAL_LIST_SCORES: ListScores = {
  scores: new Map(),
  complete: true,
  floor: 0,
};

export const scoredHits = (
  hits: { _id?: string | null; _score?: number | null }[],
  listSize: number,
  partial = false,
): ListScores => {
  const finite = hits.flatMap((h) =>
    typeof h._id === 'string' &&
    typeof h._score === 'number' &&
    Number.isFinite(h._score)
      ? [[h._id, h._score] as const]
      : [],
  );
  return {
    scores: new Map(finite),
    complete: !partial && hits.length < listSize,
    floor: finite.length > 0 ? Math.min(...finite.map(([, s]) => s)) : 0,
  };
};

const scoreIn = (list: ListScores | undefined, id: string): number => {
  if (!list) return 0;
  const score = list.scores.get(id);
  if (score !== undefined) return score;
  return list.complete ? 0 : list.floor;
};

export const cutFused = (args: {
  ids: string[];
  keyword?: ListScores;
  vector?: ListScores;
  vectorWeight: number;
}): { kept: string[]; cutoff: RelevanceCutoffDto } => {
  const { ids, keyword, vector, vectorWeight } = args;
  const n = ids.length;
  const untouched = (
    reason: 'no_elbow' | 'below_min_keep',
  ): { kept: string[]; cutoff: RelevanceCutoffDto } => ({
    kept: ids,
    cutoff: {
      applied: false,
      reason,
      kept: n,
      matched_before_cutoff: n,
      cutoff_score: null,
      candidates_examined: n,
    },
  });

  if (!keyword && !vector) return untouched('no_elbow');
  if (n <= FUSED_CUT_FLOOR) return untouched('below_min_keep');

  const hybrid = (id: string) =>
    scoreIn(keyword, id) + vectorWeight * scoreIn(vector, id);
  const sorted = ids.map(hybrid).sort((a, b) => b - a);
  const top = sorted[0];
  const threshold =
    top > 0
      ? Math.min(FUSED_CUT_FRACTION * top, sorted[FUSED_CUT_FLOOR])
      : -Infinity;
  const kept = ids.filter(
    (id, i) => i < FUSED_CUT_FLOOR || hybrid(id) >= threshold,
  );
  const applied = kept.length < n;

  return {
    kept,
    cutoff: {
      applied,
      reason: applied ? null : 'no_elbow',
      kept: kept.length,
      matched_before_cutoff: n,
      cutoff_score: applied ? threshold : null,
      candidates_examined: n,
    },
  };
};
