export const FUSION_DISTANCE_WEIGHT_EXACT = 0.5;
export const FUSION_DISTANCE_WEIGHT_REGION = 0.5;
const NEAR_COUNT = 5;
const MIN_NEAR_MILES = 0.5;
const MAX_NEAR_MILES = 50;
const SCALE_FACTOR = 4;
const MIN_SCALE_MILES = 1;
const NO_POINT_SCORE = 0.5;

export function densityScaleMiles(miles: readonly number[]): number {
  const sorted = miles.filter(Number.isFinite).sort((a, b) => a - b);
  const nearest = sorted[Math.min(sorted.length, NEAR_COUNT) - 1] ?? 0;
  const clipped = Math.min(MAX_NEAR_MILES, Math.max(MIN_NEAR_MILES, nearest));
  return Math.max(MIN_SCALE_MILES, SCALE_FACTOR * clipped);
}

export function distanceScore(miles: number, scaleMiles: number): number {
  return Math.exp(-Math.max(0, miles) / scaleMiles);
}

export function stretchedRelevance(share: number, cutShare: number): number {
  const cut = Math.min(0.99, Math.max(0, cutShare));
  return Math.max(0, (share - cut) / (1 - cut));
}

export function orderByDistanceScore(input: {
  order: readonly string[];
  relevance: ReadonlyMap<string, number>;
  miles: ReadonlyMap<string, number | undefined>;
  weight: number;
  cutShare?: number;
  needKeys?: ReadonlySet<string>;
  /** The services the distance scale is read from; default: `order`. */
  scaleKeys?: readonly string[];
}): string[] {
  const {
    order,
    relevance,
    miles,
    weight,
    cutShare = 0,
    needKeys,
    scaleKeys = order,
  } = input;
  const top = Math.max(0, ...order.map((key) => relevance.get(key) ?? 0)) || 1;
  const scale = densityScaleMiles(
    scaleKeys.flatMap((key) => {
      const d = miles.get(key);
      return d === undefined ? [] : [d];
    }),
  );
  const position = new Map(order.map((key, i) => [key, i]));
  const score = new Map<string, number>();
  for (const key of order) {
    const stretched = stretchedRelevance(
      (relevance.get(key) ?? 0) / top,
      cutShare,
    );
    const d = miles.get(key);
    const near = d === undefined ? NO_POINT_SCORE : distanceScore(d, scale);
    const carriesNeed = needKeys !== undefined && needKeys.has(key);
    const distanceShare = carriesNeed ? 1 : stretched;
    score.set(key, stretched + weight * near * distanceShare);
  }
  return [...order].sort(
    (a, b) =>
      score.get(b)! - score.get(a)! || position.get(a)! - position.get(b)!,
  );
}
