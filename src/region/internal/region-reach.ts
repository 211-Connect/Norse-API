import area from '@turf/area';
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

/**
 * A Region's core: its outline pulled in from every edge, for the "Area only"
 * service-area test of an area search, so a service area that only grazes
 * the Region along its border is not listed (ISS-2954) — see
 * docs/area-search.md.
 *
 * Service areas and Region outlines come from different sources, so along a
 * shared border they cross back and forth in strips typically 100–500 m wide
 * (rarely 750 m). A service area reaching less than the inset into the Region
 * no longer intersects its core.
 */

/**
 * Inset of a Region part of at least `CORE_SMALL_PART_KM2`, in km. Chosen by
 * sweeping 400 m–1 km over 145,000 production matches (docs/area-search.md):
 * at 500 m and less border strips come back by the thousand; 600–750 m drop
 * the fewest real overlaps, and 750 m keeps a margin above that edge.
 */
export const CORE_INSET_KM = 0.75;

/** Inset of a smaller part (a ZIP, a small town, an island), in km. */
export const CORE_SMALL_INSET_KM = 0.25;

/** Parts smaller than this get the small inset. */
export const CORE_SMALL_PART_KM2 = 200;

/**
 * Tolerances tried in order until the core is small enough, in degrees. Far
 * finer than the radius ones: the inset is a few hundred metres, so the
 * simplify error (up to the tolerance, 0.0001° ≈ 11 m first) must stay small
 * beside it.
 */
export const CORE_TOLERANCES_DEG = [0.0001, 0.0005, 0.001, 0.005] as const;

/** Points a core may have before a coarser tolerance is tried. */
export const CORE_MAX_POINTS = 2000;

/**
 * Points the simplified outline may have before it is buffered. An inward
 * buffer costs far more than an outward one on a detailed edge (every
 * concave vertex gets an arc and the offset curve crosses itself), so a
 * coastline of tens of thousands of points is simplified further first.
 */
export const CORE_MAX_INPUT_POINTS = 4000;

/** The inset of one polygon part (outer ring and holes), in km. */
export function coreInsetKm(part: Polygon): number {
  const km2 = area(part) / 1e6;
  return km2 < CORE_SMALL_PART_KM2 ? CORE_SMALL_INSET_KM : CORE_INSET_KM;
}

const partsOf = (outline: OutlineGeometry): Polygon[] =>
  outline.type === 'Polygon'
    ? [outline]
    : outline.coordinates.map((coordinates) => ({
        type: 'Polygon',
        coordinates,
      }));

function simplified(
  outline: OutlineGeometry,
  toleranceDeg: number,
): OutlineGeometry | null {
  const feature: Feature<OutlineGeometry> = {
    type: 'Feature',
    properties: {},
    geometry: outline,
  };
  const geometry = simplify(feature, { tolerance: toleranceDeg }).geometry;
  return isUsableOutline(geometry) ? geometry : null;
}

function shrinkPart(part: Polygon): Polygon[] {
  const shrunk = buffer(part, -coreInsetKm(part), {
    units: 'kilometers',
    steps: STEPS,
  })?.geometry;
  // A part narrower than twice its inset vanishes: keep it whole, so a
  // service area inside it still matches.
  if (!isUsableOutline(shrunk)) return [part];
  return partsOf(shrunk);
}

function shrink(outline: OutlineGeometry): OutlineGeometry {
  const shrunk = partsOf(outline).flatMap(shrinkPart);
  return shrunk.length === 1
    ? shrunk[0]
    : {
        type: 'MultiPolygon',
        coordinates: shrunk.map((part) => part.coordinates),
      };
}

/**
 * The Region's core: each part pulled in by `coreInsetKm` (750 m, or 250 m
 * for a part under 200 km²), a part too narrow to survive kept whole. `null`
 * for a geometry that is not a Polygon/MultiPolygon. Throws when Turf cannot
 * buffer it.
 *
 * The outline is simplified first, with the finest tolerance that leaves at
 * most `CORE_MAX_INPUT_POINTS`, so the core's edge sits within that
 * tolerance (about 11 m with the first one) of the exact inset.
 */
export function coreGeometry(outline: unknown): OutlineGeometry | null {
  if (!isUsableOutline(outline)) return null;
  let result: OutlineGeometry | null = null;
  for (const [i, tolerance] of CORE_TOLERANCES_DEG.entries()) {
    const last = i === CORE_TOLERANCES_DEG.length - 1;
    const simple = simplified(outline, tolerance) ?? outline;
    if (!last && countPoints(simple) > CORE_MAX_INPUT_POINTS) continue;
    result = shrink(simple);
    if (countPoints(result) <= CORE_MAX_POINTS) return result;
  }
  return result;
}
