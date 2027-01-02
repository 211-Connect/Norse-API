import type { ReachGeometry } from './area-match';
import { orderByDistanceScore } from '../ranking/distance-score';

export const REGION_PROXIMITY_WEIGHT = 4;

export function lonLatOf(point: unknown): [number, number] | undefined {
  const pair = (lon: unknown, lat: unknown): [number, number] | undefined =>
    typeof lon === 'number' && typeof lat === 'number' ? [lon, lat] : undefined;
  if (Array.isArray(point)) return pair(point[0], point[1]);
  if (typeof point === 'string') {
    const [lat, lon] = point.split(',').map(Number);
    return Number.isFinite(lat) && Number.isFinite(lon)
      ? [lon, lat]
      : undefined;
  }
  if (point && typeof point === 'object') {
    const p = point as { lat?: unknown; lon?: unknown; coordinates?: unknown };
    if (Array.isArray(p.coordinates))
      return pair(p.coordinates[0], p.coordinates[1]);
    return pair(p.lon, p.lat);
  }
  return undefined;
}

const EARTH_RADIUS_MILES = 3958.8;
const RADIANS = Math.PI / 180;

type Ring = number[][];

const polygonsOf = (outline: ReachGeometry): Ring[][] => {
  if (outline.type === 'Polygon') return [outline.coordinates as Ring[]];
  if (outline.type === 'MultiPolygon') return outline.coordinates as Ring[][];
  return [];
};

const insideRing = (x: number, y: number, ring: Ring): boolean => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
};

const insidePolygon = (x: number, y: number, rings: Ring[]): boolean =>
  rings.length > 0 &&
  insideRing(x, y, rings[0]) &&
  !rings.slice(1).some((hole) => insideRing(x, y, hole));

const segmentDistance = (
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number => {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t =
    lengthSquared === 0
      ? 0
      : Math.max(
          0,
          Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared),
        );
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};

export function milesToOutline(
  point: readonly [number, number],
  outline: ReachGeometry,
): number {
  const [lon, lat] = point;
  const polygons = polygonsOf(outline);
  if (polygons.some((rings) => insidePolygon(lon, lat, rings))) return 0;
  const milesPerDegree = EARTH_RADIUS_MILES * RADIANS;
  const xScale = milesPerDegree * Math.cos(lat * RADIANS);
  let best = Number.POSITIVE_INFINITY;
  for (const rings of polygons) {
    for (const ring of rings) {
      for (let i = 1; i < ring.length; i++) {
        const d = segmentDistance(
          0,
          0,
          (ring[i - 1][0] - lon) * xScale,
          (ring[i - 1][1] - lat) * milesPerDegree,
          (ring[i][0] - lon) * xScale,
          (ring[i][1] - lat) * milesPerDegree,
        );
        if (d < best) best = d;
      }
    }
  }
  return best;
}

export function milesToOutlines(
  point: readonly [number, number],
  outlines: readonly ReachGeometry[],
): number {
  return Math.min(...outlines.map((outline) => milesToOutline(point, outline)));
}

export function outlineCentre(
  outlines: readonly ReachGeometry[],
): [number, number] | undefined {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [outer] of outlines.flatMap(polygonsOf)) {
    for (const [lon, lat] of outer) {
      west = Math.min(west, lon);
      east = Math.max(east, lon);
      south = Math.min(south, lat);
      north = Math.max(north, lat);
    }
  }
  return west <= east ? [(west + east) / 2, (south + north) / 2] : undefined;
}

const proximityVotes = (
  keys: readonly string[],
  miles: ReadonlyMap<string, number | undefined>,
  weight: number,
  k: number,
): Map<string, number> => {
  const located = keys
    .map((key) => ({ key, d: miles.get(key) }))
    .filter((e): e is { key: string; d: number } => e.d !== undefined)
    .sort((a, b) => a.d - b.d);
  const votes = new Map<string, number>();
  located.forEach((entry, i) => {
    const rank =
      i > 0 && located[i - 1].d === entry.d
        ? k + 1 + located.findIndex((e) => e.d === entry.d)
        : k + 1 + i;
    votes.set(entry.key, weight / rank);
  });
  return votes;
};

export function orderByRegion(input: {
  order: readonly string[];
  relevance: ReadonlyMap<string, number>;
  miles: ReadonlyMap<string, number | undefined>;
  bandMiles: number;
  weight: number;
  k: number;
}): string[] {
  const { order, relevance, miles, bandMiles, weight, k } = input;
  const position = new Map(order.map((key, i) => [key, i]));
  const banded = bandMiles > 0;
  const inBand = (key: string) => {
    const d = miles.get(key);
    return !banded || d === undefined || d <= bandMiles;
  };
  const inside = order.filter(inBand);
  const outside = order.filter((key) => !inBand(key));
  const score = new Map<string, number>();
  const base = (key: string) => relevance.get(key) ?? 0;
  if (banded) {
    for (const key of inside) {
      const d = miles.get(key);
      const value =
        d === undefined ? 0 : 1 - Math.log1p(d) / Math.log1p(bandMiles);
      score.set(key, base(key) + (weight * value) / (k + 1));
    }
  } else {
    const votes = proximityVotes(inside, miles, weight, k);
    for (const key of inside) score.set(key, base(key) + (votes.get(key) ?? 0));
  }
  const outsideVotes = proximityVotes(outside, miles, weight, k);
  for (const key of outside) {
    score.set(key, base(key) + (outsideVotes.get(key) ?? 0));
  }
  const byScore = (a: string, b: string) =>
    score.get(b)! - score.get(a)! || position.get(a)! - position.get(b)!;
  return [...inside.sort(byScore), ...outside.sort(byScore)];
}

export function orderByRegionDistance(input: {
  order: readonly string[];
  miles: ReadonlyMap<string, number | undefined>;
}): string[] {
  const { order, miles } = input;
  const position = new Map(order.map((key, i) => [key, i]));
  const distance = (key: string) => miles.get(key) ?? Number.POSITIVE_INFINITY;
  return [...order].sort((a, b) => {
    const da = distance(a);
    const db = distance(b);
    if (da === db) return position.get(a)! - position.get(b)!;
    return da - db;
  });
}

export function orderByRegionHybrid(input: {
  order: readonly string[];
  relevance: ReadonlyMap<string, number>;
  miles: ReadonlyMap<string, number | undefined>;
  bandMiles: number;
  milesToSimilarServices?: readonly number[];
  cutShare?: number;
  needKeys?: ReadonlySet<string>;
}): string[] {
  const {
    order,
    relevance,
    miles,
    bandMiles,
    milesToSimilarServices: milesToSimilarServices,
    cutShare,
    needKeys,
  } = input;
  const inBand = (key: string) => {
    const d = miles.get(key);
    return bandMiles <= 0 || d === undefined || d <= bandMiles;
  };
  const rank = (keys: string[]) =>
    orderByDistanceScore({
      order: keys,
      relevance,
      miles,
      milesToSimilarServices: milesToSimilarServices,
      cutShare,
      needKeys,
    });
  return [
    ...rank(order.filter(inBand)),
    ...rank(order.filter((k) => !inBand(k))),
  ];
}
