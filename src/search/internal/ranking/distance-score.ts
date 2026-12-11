export const FUSION_DISTANCE_WEIGHT_EXACT = 0.5;
export const FUSION_DISTANCE_WEIGHT_REGION = 0.25;
const NEAR_COUNT = 5;
const MIN_NEAR_MILES = 0.5;
const MAX_NEAR_MILES = 50;
const SCALE_FACTOR = 4;
const MIN_SCALE_MILES = 1;
const NO_POINT_SCORE = 0.5;
const RELEVANT_SHARE = 0.3;

export function densityScaleMiles(miles: readonly number[]): number {
  const sorted = miles.filter(Number.isFinite).sort((a, b) => a - b);
  const nearest = sorted[Math.min(sorted.length, NEAR_COUNT) - 1] ?? 0;
  const clipped = Math.min(MAX_NEAR_MILES, Math.max(MIN_NEAR_MILES, nearest));
  return Math.max(MIN_SCALE_MILES, SCALE_FACTOR * clipped);
}

export function distanceScore(miles: number, scaleMiles: number): number {
  return Math.exp(-Math.max(0, miles) / scaleMiles);
}

export function orderByDistanceScore(input: {
  order: readonly string[];
  relevance: ReadonlyMap<string, number>;
  miles: ReadonlyMap<string, number | undefined>;
  weight: number;
  needKeys?: ReadonlySet<string>;
  guard?: boolean;
}): string[] {
  const { order, relevance, miles, weight, needKeys, guard = true } = input;
  const top = Math.max(0, ...order.map((key) => relevance.get(key) ?? 0)) || 1;
  const scale = densityScaleMiles(
    order.flatMap((key) => {
      const d = miles.get(key);
      return d === undefined ? [] : [d];
    }),
  );
  const position = new Map(order.map((key, i) => [key, i]));
  const score = new Map<string, number>();
  for (const key of order) {
    const share = (relevance.get(key) ?? 0) / top;
    const d = miles.get(key);
    const near = d === undefined ? NO_POINT_SCORE : distanceScore(d, scale);
    const relevant = share >= RELEVANT_SHARE || needKeys?.has(key) === true;
    score.set(key, share + weight * near * (!guard || relevant ? 1 : share));
  }
  return [...order].sort(
    (a, b) =>
      score.get(b)! - score.get(a)! || position.get(a)! - position.get(b)!,
  );
}
