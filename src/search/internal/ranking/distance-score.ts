const LEAVING_LOSS = 0.1;
const DROP_LOSS = 0.2;
const LOSS_PER_TURN = 0.1;
export const KIND_COUNT = 20;
const MIN_TURN_MILES = 2;
const MAX_TURN_MILES = 50;
const DOUBT_TURNS = 2;
const CLEARLY_MORE_RELEVANT = 0.5;

export function turnMiles(kindMiles: readonly number[]): number {
  const sorted = kindMiles.filter(Number.isFinite).sort((a, b) => a - b);
  const reach =
    sorted[Math.min(sorted.length, KIND_COUNT) - 1] ?? MAX_TURN_MILES;
  return Math.min(MAX_TURN_MILES, Math.max(MIN_TURN_MILES, reach));
}

export function distanceLoss(miles: number, turn: number, doubt = 0): number {
  const leaving = 1 - 1 / (1 + miles);
  const turns = miles / turn + doubt;
  const drop = 1 - 1 / (1 + turns ** 4);
  return LEAVING_LOSS * leaving + DROP_LOSS * drop + LOSS_PER_TURN * turns;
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
  kindMiles?: readonly number[];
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
  const turn = turnMiles(input.kindMiles ?? listMiles);
  const top = Math.max(0, ...order.map((key) => relevance.get(key) ?? 0)) || 1;
  const rows = order.map((key) => {
    const stretched = stretchedRelevance(
      (relevance.get(key) ?? 0) / top,
      cutShare,
    );
    const doubt = needKeys?.has(key) ? 0 : DOUBT_TURNS * (1 - stretched);
    const away = miles.get(key);
    const loss = distanceLoss(away ?? turn, turn, doubt);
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
