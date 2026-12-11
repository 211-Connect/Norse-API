import buffer from '@turf/buffer';
import simplify from '@turf/simplify';
import type { Feature, MultiPolygon, Polygon } from 'geojson';

/**
 * A Region's outline grown by some miles: the shape an area search's radius
 * reaches (`distance` with `region`) — see docs/area-search.md.
 *
 * The outline is simplified first (Douglas–Peucker), then buffered with round
 * joins. Both steps can only pull the edge inward, by at most the simplify
 * tolerance and by the chord of each arc segment, so the buffer distance is
 * padded by both: the result always covers every point within `miles` of
 * the outline, and may reach up to about `toleranceMiles + 0.5 %` further.
 * Errors only ever add results, never drop them.
 */

/** Tolerances tried in order until the result is small enough, in degrees. */
export const REACH_TOLERANCES_DEG = [0.001, 0.005, 0.02, 0.05] as const;

/** Points a grown outline may have before a coarser tolerance is tried. */
export const REACH_MAX_POINTS = 2000;

/** Arc segments per quarter circle (Turf's `steps`). */
const STEPS = 8;

/** Miles in one degree of latitude, the most a degree spans anywhere. */
const MILES_PER_DEGREE = 69.2;

/** A buffered polygon's chords are inside the true circle: grow by 1/cos(half a step). */
const ARC_FACTOR = 1 / Math.cos(Math.PI / (4 * STEPS) / 2);

export type OutlineGeometry = Polygon | MultiPolygon;

const isOutline = (geometry: unknown): geometry is OutlineGeometry => {
  const type = (geometry as { type?: unknown } | null)?.type;
  return type === 'Polygon' || type === 'MultiPolygon';
};

const GEOJSON_MIN_RING_POINTS = 4;

export const isUsableOutline = (
  geometry: unknown,
): geometry is OutlineGeometry =>
  isOutline(geometry) &&
  Array.isArray(geometry.coordinates) &&
  (geometry.type === 'Polygon'
    ? [geometry.coordinates]
    : geometry.coordinates
  ).some(
    (polygon) =>
      Array.isArray(polygon) &&
      Array.isArray(polygon[0]) &&
      polygon[0].length >= GEOJSON_MIN_RING_POINTS,
  );

export const countPoints = (geometry: OutlineGeometry): number =>
  geometry.type === 'Polygon'
    ? geometry.coordinates.reduce((n, ring) => n + ring.length, 0)
    : geometry.coordinates.reduce(
        (n, polygon) => n + polygon.reduce((m, ring) => m + ring.length, 0),
        0,
      );

function grow(
  outline: OutlineGeometry,
  miles: number,
  toleranceDeg: number,
): OutlineGeometry | null {
  const feature: Feature<OutlineGeometry> = {
    type: 'Feature',
    properties: {},
    geometry: outline,
  };
  const simple = simplify(feature, { tolerance: toleranceDeg });
  const padded = (miles + toleranceDeg * MILES_PER_DEGREE) * ARC_FACTOR;
  const grown = buffer(simple, padded, { units: 'miles', steps: STEPS });
  const geometry = grown?.geometry;
  return isOutline(geometry) ? geometry : null;
}

/**
 * The outline grown by `miles`, or `null` for `miles` ≤ 0 or a geometry that
 * is not a Polygon/MultiPolygon. Throws when Turf cannot buffer it.
 */
export function reachGeometry(
  outline: unknown,
  miles: number,
): OutlineGeometry | null {
  if (!(miles > 0) || !isOutline(outline)) return null;
  let result: OutlineGeometry | null = null;
  for (const tolerance of REACH_TOLERANCES_DEG) {
    result = grow(outline, miles, tolerance);
    if (result && countPoints(result) <= REACH_MAX_POINTS) return result;
  }
  return result;
}
