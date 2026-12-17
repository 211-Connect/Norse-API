import { MAX_REACH_MILES } from 'src/region/internal';

/**
 * The retired `area_match` setting — see docs/area-search.md. Still accepted on
 * `GET /search` (and a printable directory's `areaMatch`) so old callers keep
 * working, but ignored: the response carries `Deprecation: true`. Every area
 * search now lists a resource whose service area overlaps the area OR whose
 * location is inside it (or within `distance` miles of it).
 */
export const AREA_MATCH_VALUES = [
  'located',
  'located_or_serving',
  'serving',
] as const;
export type AreaMatch = (typeof AREA_MATCH_VALUES)[number];

/**
 * What the radius of an area search (`distance` with `region`) reaches — see
 * docs/area-search.md.
 *
 * - `located` (default): a resource whose location (`location.point`) is
 *   inside the area grown by `distance` miles.
 * - `serving`: a resource whose `service_area` reaches into the grown area.
 */
export const RADIUS_MATCH_VALUES = ['located', 'serving'] as const;
export type RadiusMatch = (typeof RADIUS_MATCH_VALUES)[number];

export const DEFAULT_RADIUS_MATCH: RadiusMatch = 'located';

/** The tenant's CMS default, or `located` when unset or invalid. */
export function tenantRadiusMatch(config: {
  radius_match?: unknown;
}): RadiusMatch {
  return (RADIUS_MATCH_VALUES as readonly unknown[]).includes(
    config.radius_match,
  )
    ? (config.radius_match as RadiusMatch)
    : DEFAULT_RADIUS_MATCH;
}

/** The largest `distance` an area search takes, in miles. */
export const MAX_AREA_DISTANCE_MI = MAX_REACH_MILES;

/**
 * Which resources with neither a location (`location.point`) nor a
 * `service_area` an area search also lists. They can't be placed in any area,
 * so they are listed in every area search or not at all.
 *
 * - `none`: left out.
 * - `virtual` (default): only virtual services
 *   (`location.physical_address.type: virtual`), which serve everyone.
 * - `all`: every one of them, including physical services missing an address.
 */
export const UNLOCATED_VALUES = ['none', 'virtual', 'all'] as const;
export type Unlocated = (typeof UNLOCATED_VALUES)[number];

export const DEFAULT_UNLOCATED: Unlocated = 'virtual';

/**
 * The tenant's CMS default, or `virtual` when unset or invalid. Reads the
 * boolean `include_unlocated_in_area_search` a cache written before
 * `unlocated_in_area_search` existed may still hold (`true` → `all`).
 */
export function tenantUnlocated(config: {
  unlocated_in_area_search?: unknown;
  include_unlocated_in_area_search?: unknown;
}): Unlocated {
  if (
    (UNLOCATED_VALUES as readonly unknown[]).includes(
      config.unlocated_in_area_search,
    )
  ) {
    return config.unlocated_in_area_search as Unlocated;
  }
  if (config.include_unlocated_in_area_search === true) return 'all';
  return DEFAULT_UNLOCATED;
}

/** At most this many Region ids in one `region` param. */
export const MAX_REGION_IDS = 20;

/** What a search filters by when it is scoped to Regions. */
export interface AreaFilter {
  regionIds: string[];
  /** Miles past the outline; 0 searches the area only. */
  distance: number;
  /** What the radius reaches; unused when `distance` is 0. */
  radiusMatch: RadiusMatch;
  /** Which resources with neither a location nor a service_area also match. */
  unlocated: Unlocated;
  /**
   * Each Region grown by `distance` miles, in `regionIds` order; `null` when
   * it could not be built (that Region is then searched as its outline only).
   * Absent when `distance` is 0. Not part of the search's identity: it is
   * derived from `regionIds` and `distance`.
   */
  reach?: (ReachGeometry | null)[];
  /**
   * Each Region's own outline, in `regionIds` order; `null` when it could not
   * be loaded. Only on a v2 area search with region distance on. Not part of
   * the search's identity, like `reach`.
   */
  outlines?: (ReachGeometry | null)[];
  /**
   * Each Region's core (its outline pulled in by 750 m), in `regionIds`
   * order, for the "Area only" service-area test; `null` when it could not be
   * built (that Region's test then uses its full outline). Absent: every
   * Region uses its full outline. Not part of the search's identity, like
   * `reach`. See docs/area-search.md.
   */
  cores?: (ReachGeometry | null)[];
}

/** A Region grown by some miles: GeoJSON Polygon or MultiPolygon. */
export type ReachGeometry = { type: string; coordinates: unknown };

export const REGION_PARAM_DESCRIPTION =
  'Search an area instead of a point: one or more Region ids (comma list, up ' +
  'to 20), e.g. `county:53077` or `county:53077,county:53033` — `state:XX`, ' +
  '`county:<5-digit FIPS>`, `place:<7-digit Census GEOID>` or `zip:<5 ' +
  'digits>`. A resource is returned when its service_area overlaps any of ' +
  'them or its location is inside one; with `distance`, also when its ' +
  'location is within `distance` miles of one (see `radius_match`). Takes ' +
  'precedence over `coords`: `geo_type` is ignored, and `coords`, if sent, ' +
  'only sets the origin for `sort=distance`; without `coords`, that sort ' +
  'measures miles from the Region outline (0 inside it). Unknown ids are a 400. Ids come ' +
  'from `GET /geocoding/forward` (`region_id`). See docs/area-search.md.';

export const AREA_MATCH_PARAM_DESCRIPTION =
  'Deprecated and ignored; the response carries `Deprecation: true`. An area ' +
  'search lists resources whose service_area overlaps the area or whose ' +
  'location is inside it. Use `distance` and `radius_match` to reach past it.';

export const RADIUS_MATCH_PARAM_DESCRIPTION =
  'Only with `region` and `distance` > 0: what the radius reaches. ' +
  '`located`: resources whose location is within `distance` miles of the ' +
  'area. `serving`: resources whose service_area reaches within `distance` ' +
  'miles of it. Absent: the tenant default from the CMS, else `located`.';

export const AREA_DISTANCE_PARAM_DESCRIPTION =
  'Radius in miles. With `coords`: resources within this distance of the ' +
  "point. With `region`: miles past the area's outline (0–100, 0 = the area " +
  'only); the area grown by this many miles is in `GET ' +
  '/regions/:id?distance=`. Otherwise ignored.';

export const UNLOCATED_PARAM_DESCRIPTION =
  'Only with `region`. Which resources with neither a location nor a ' +
  'service_area, which cannot be placed in any area, are also returned in ' +
  'every area search: `none`, `virtual` (only virtual services) or `all`. ' +
  'Absent: the tenant default from the CMS, else `virtual`.';
