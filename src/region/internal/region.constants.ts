import { ParameterBadRequestException } from '../../common/errors/api-error';
import { ValidationArguments } from 'class-validator';

/**
 * The alias Dagster loads (PR #602). Services search reads Region shapes from
 * it with `indexed_shape`, so both modules must name the same alias.
 */
export const REGIONS_INDEX = 'regions';

/**
 * A Place id: `place:5363000` (7-digit Census place GEOID) or
 * `place:gnis:01522828` (8-digit GNIS feature id, a rural community that is
 * not a Census Place).
 */
export const PLACE_ID_PATTERN = /^place:(\d{7}|gnis:\d{8})$/;

/**
 * `state:MO`, `county:29095` (5-digit FIPS), a Place id (`PLACE_ID_PATTERN`)
 * or `zip:64130`.
 */
export const REGION_ID_PATTERN =
  /^(state:[A-Z]{2}|county:\d{5}|place:(\d{7}|gnis:\d{8})|zip:\d{5})$/;

/** What a Place's `place_type` can be, for the OpenAPI descriptions. */
export const PLACE_TYPE_DESCRIPTION =
  'Known values include city, town, cdp and unknown (derived from the Census ' +
  'classification) and community; more may be added. `community` is a named ' +
  'community from USGS GNIS with a boundaries.io polygon; the polygon is not ' +
  'a legal limit (closer to a postal area).';

/** Where a Region document keeps its boundary. */
export const REGION_GEOMETRY_PATH = 'geometry';

/** The validation message for a Region id, alone or as each item of a list. */
export function regionIdMessage({ property, value }: ValidationArguments) {
  const subject = Array.isArray(value) ? `each value in ${property}` : property;
  return `${subject} must be state:XX, county:<5-digit FIPS>, place:<7-digit GEOID>, place:gnis:<8-digit GNIS id> or zip:<5 digits>`;
}

export function unknownRegionsError(ids: readonly string[]) {
  return ParameterBadRequestException.naming(
    'region',
    'invalid_value',
    `Unknown Region id(s): ${ids.join(', ')}`,
  );
}
