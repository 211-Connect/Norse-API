const ANY_MILES_LOSS = 0.1;
const FAR_MILES_LOSS = 0.2;
const LOSS_PER_SIMILAR_SPAN = 0.1;
export const SIMILAR_SERVICE_COUNT = 20;
const MIN_SIMILAR_MILES = 2;
const MAX_SIMILAR_MILES = 50;
const MISSING_NEED_PENALTY = 2;
const CLEARLY_MORE_RELEVANT = 0.5;

export function similarMiles(
  milesToSimilarServices: readonly number[],
): number {
  const sorted = milesToSimilarServices
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const reach =
    sorted[Math.min(sorted.length, SIMILAR_SERVICE_COUNT) - 1] ??
    MAX_SIMILAR_MILES;
  return Math.min(MAX_SIMILAR_MILES, Math.max(MIN_SIMILAR_MILES, reach));
}

export function distanceLoss(
  miles: number,
  similar: number,
  missingNeedPenalty = 0,
): number {
  const anyMiles = 1 - 1 / (1 + miles);
  const similarSpans = miles / similar + missingNeedPenalty;
  const farMiles = 1 - 1 / (1 + similarSpans ** 4);
  return (
    ANY_MILES_LOSS * anyMiles +
    FAR_MILES_LOSS * farMiles +
    LOSS_PER_SIMILAR_SPAN * similarSpans
  );
}

export function stretchedRelevance(share: number, cutShare: number): number {
  const cut = Math.min(0.99, Math.max(0, cutShare));
  return Math.max(0, (share - cut) / (1 - cut));
}

type Scored = { key: string; relevance: number; score: number };

function bestFirstAfterClearlyMoreRelevant(rows: readonly Scored[]): string[] {
  const byRelevance = [...rows].sort((a, b) => b.relevance - a.relevance);
  const placed = new Set<string>();
  while (placed.size < rows.length) {
    const waiting = byRelevance.filter((row) => !placed.has(row.key));
    const open = waiting.filter(
      (row) => row.relevance > waiting[0].relevance - CLEARLY_MORE_RELEVANT,
    );
    placed.add(open.reduce((a, b) => (b.score > a.score ? b : a)).key);
  }
  return [...placed];
}

export function orderByDistanceScore(input: {
  order: readonly string[];
  relevance: ReadonlyMap<string, number>;
  miles: ReadonlyMap<string, number | undefined>;
  milesToSimilarServices?: readonly number[];
  cutShare?: number;
  needKeys?: ReadonlySet<string>;
  explain?: (
    key: string,
    distance: {
      miles?: number;
      relevance: number;
      loss: number;
      score: number;
    },
  ) => void;
}): string[] {
  const { order, relevance, miles, cutShare = 0, needKeys, explain } = input;
  const listMiles = order.flatMap((key) => miles.get(key) ?? []);
  const similar = similarMiles(input.milesToSimilarServices ?? listMiles);
  const top = Math.max(0, ...order.map((key) => relevance.get(key) ?? 0)) || 1;
  const rows = order.map((key) => {
    const stretched = stretchedRelevance(
      (relevance.get(key) ?? 0) / top,
      cutShare,
    );
    const missingNeedPenalty = needKeys?.has(key)
      ? 0
      : MISSING_NEED_PENALTY * (1 - stretched);
    const away = miles.get(key);
    const loss = distanceLoss(away ?? similar, similar, missingNeedPenalty);
    const score = stretched - loss;
    explain?.(key, {
      ...(away !== undefined && { miles: away }),
      relevance: stretched,
      loss,
      score,
    });
    return { key, relevance: stretched, score };
  });
  return bestFirstAfterClearlyMoreRelevant(rows);
}
