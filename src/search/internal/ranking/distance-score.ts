const DISTANCE_WEIGHT = 0.3;
const TAIL_SLOPE = 0.25;
const KIND_COUNT = 20;
const MIN_TURN_MILES = 2;
const MAX_TURN_MILES = 50;
const NO_POINT_TURNS = 1;
const CLEARLY_MORE_RELEVANT = 0.4;

export function turnMiles(kindMiles: readonly number[]): number {
  const sorted = kindMiles.filter(Number.isFinite).sort((a, b) => a - b);
  const reach =
    sorted[Math.min(sorted.length, KIND_COUNT) - 1] ?? MAX_TURN_MILES;
  return Math.min(MAX_TURN_MILES, Math.max(MIN_TURN_MILES, reach));
}

export function distanceLoss(turns: number): number {
  const x = Math.max(0, turns);
  const drop = 1 - 1 / (1 + x ** 4);
  return DISTANCE_WEIGHT * (drop + TAIL_SLOPE * x);
}

export function stretchedRelevance(share: number, cutShare: number): number {
  const cut = Math.min(0.99, Math.max(0, cutShare));
  return Math.max(0, (share - cut) / (1 - cut));
}

type Scored = { key: string; relevance: number; score: number };

function keepBelowClearlyMoreRelevant(rows: readonly Scored[]): Scored[] {
  const byRelevance = [...rows].sort((a, b) => b.relevance - a.relevance);
  let ceiling = Number.POSITIVE_INFINITY;
  let next = 0;
  return byRelevance.map((row) => {
    while (
      byRelevance[next].relevance >=
      row.relevance + CLEARLY_MORE_RELEVANT
    ) {
      ceiling = Math.min(ceiling, byRelevance[next].score);
      next++;
    }
    return { ...row, score: Math.min(row.score, ceiling) };
  });
}

export function orderByDistanceScore(input: {
  order: readonly string[];
  relevance: ReadonlyMap<string, number>;
  miles: ReadonlyMap<string, number | undefined>;
  kindMiles?: readonly number[];
  cutShare?: number;
  needKeys?: ReadonlySet<string>;
}): string[] {
  const { order, relevance, miles, cutShare = 0, needKeys } = input;
  const listMiles = order.flatMap((key) => miles.get(key) ?? []);
  const turn = turnMiles(input.kindMiles ?? listMiles);
  const top = Math.max(0, ...order.map((key) => relevance.get(key) ?? 0)) || 1;
  const position = new Map(order.map((key, i) => [key, i]));
  const rows = order.map((key) => {
    const stretched = stretchedRelevance(
      (relevance.get(key) ?? 0) / top,
      cutShare,
    );
    const d = miles.get(key);
    const turns = d === undefined ? NO_POINT_TURNS : d / turn;
    const doubt = needKeys?.has(key) ? 0 : 1 - stretched;
    return {
      key,
      relevance: stretched,
      score: stretched - distanceLoss(turns + doubt),
    };
  });
  return keepBelowClearlyMoreRelevant(rows)
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.relevance - a.relevance ||
        position.get(a.key)! - position.get(b.key)!,
    )
    .map((row) => row.key);
}
