import type { RelevanceCutoffDto } from '../../dto/search-response.dto';

export const FUSED_CUT_FLOOR = 20;
export const FUSED_CUT_FRACTION = 0.2;
export const NEAREST_CUT_FLOOR = 20;
export const NEAREST_CUT_FRACTION = 0.5;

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

export const bestPerGroup = (
  list: ListScores,
  groups: ReadonlyMap<string, readonly string[]>,
): ListScores => ({
  ...list,
  scores: new Map(
    [...groups].flatMap(([id, members]) => {
      const found = members.flatMap((m) => list.scores.get(m) ?? []);
      return found.length > 0 ? [[id, Math.max(...found)] as const] : [];
    }),
  ),
});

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
  fraction?: number;
  floor?: number;
}): { kept: string[]; cutoff: RelevanceCutoffDto } => {
  const { ids, keyword, vector, vectorWeight } = args;
  const fraction = args.fraction ?? FUSED_CUT_FRACTION;
  const floor = args.floor ?? FUSED_CUT_FLOOR;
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
  if (n <= floor) return untouched('below_min_keep');

  const hybrid = (id: string) =>
    scoreIn(keyword, id) + vectorWeight * scoreIn(vector, id);
  const sorted = ids.map(hybrid).sort((a, b) => b - a);
  const top = sorted[0];
  const threshold =
    top > 0 ? Math.min(fraction * top, sorted[floor]) : -Infinity;
  const kept = ids.filter((id, i) => i < floor || hybrid(id) >= threshold);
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

export const keptCutShare = (args: {
  ids: string[];
  shares: ReadonlyMap<string, number>;
  keyword?: ListScores;
  vector?: ListScores;
  vectorWeight: number;
  fraction?: number;
  floor?: number;
}): number => {
  const { shares, ...cut } = args;
  const { kept, cutoff } = cutFused(cut);
  if (!cutoff.applied) return 0;
  return Math.min(...kept.map((id) => shares.get(id) ?? 0));
};

export const NEAREST_SCORE_FLOOR_FRACTION = 0.5;

export const floorByTopScore = (args: {
  ids: string[];
  scores: ReadonlyMap<string, number>;
  fraction: number;
}): string[] => {
  const { ids, scores, fraction } = args;
  const top = Math.max(0, ...ids.map((id) => scores.get(id) ?? 0));
  if (top <= 0) return ids;
  const threshold = fraction * top;
  return ids.filter((id) => (scores.get(id) ?? 0) >= threshold);
};
