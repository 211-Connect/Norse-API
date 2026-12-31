import { Injectable, Logger } from '@nestjs/common';

import { GeocodingService } from '../../../geocoding/geocoding.service';
import {
  GeocodingProvider,
  ReverseGeocodeQueryDto,
} from '../../../geocoding/dto/geocoding.dto';
import {
  REGION_ID_PATTERN,
  RegionService,
  RegionSummaryDto,
  STATE_CODE_BY_FIPS,
} from '../../../region/internal';
import type {
  GeocodedPlace,
  SearchPlace,
  SearchPlaceInput,
} from './search-event.types';

/**
 * How long the event waits for reverse geocoding, or for the Region store,
 * before it goes without the fields they give.
 */
export const PLACE_GEOCODE_TIMEOUT_MS = 2_000;

const EMPTY: GeocodedPlace = {
  zip: null,
  city: null,
  county: null,
  countyFips: null,
  state: null,
};

/**
 * The places of a `search` event, from request parameters only (never the IP):
 *
 * - `place`, where help is wanted: with `coords`, `mode: "radius"`, the point
 *   rounded to 2 decimals (about 1 km) as `cell`, and zip, city, county,
 *   county FIPS and state from reverse geocoding that rounded point; with
 *   `region`, `mode: "region"` and the fields of that one Region (see
 *   `regionPlace`; with several ids, none); neither, `null`.
 * - `userPlace`, where the visitor is: zip, city, county, county FIPS and
 *   state of `x-user-coords` (already rounded), never the point itself.
 *
 * Geocoding is OpenCage through GeocodingService (cached in Redis), cut at
 * PLACE_GEOCODE_TIMEOUT_MS; on error or timeout the five fields are null.
 * County FIPS is OpenCage's `annotations.FIPS.county`; OpenCage has none for
 * some places (e.g. San Francisco), and then it is null.
 */
@Injectable()
export class SearchPlaceService {
  private readonly logger = new Logger(SearchPlaceService.name);

  constructor(
    private readonly geocoding: GeocodingService,
    private readonly regions: RegionService,
  ) {}

  async place(input: SearchPlaceInput): Promise<SearchPlace | null> {
    const distance = distanceOf(input.distance);
    const regionIds = regionIdsOf(input.region);
    if (regionIds.length > 0) {
      // Several Regions (API callers only; Norse sends one) have no one place.
      const fields =
        regionIds.length === 1 ? await this.regionPlace(regionIds[0]) : EMPTY;
      return { mode: 'region', distance, cell: null, ...fields };
    }
    const point = parseCoords(input.coords);
    if (!point) return null;
    const rounded: [number, number] = [round2(point[0]), round2(point[1])];
    return {
      mode: 'radius',
      distance,
      cell: `${rounded[1].toFixed(2)},${rounded[0].toFixed(2)}`,
      ...(await this.geocode(rounded)),
    };
  }

  /** null when nothing was found. */
  async userPlace(point: [number, number]): Promise<GeocodedPlace | null> {
    const found = await this.geocode(point);
    return Object.values(found).some((value) => value !== null) ? found : null;
  }

  private async geocode(point: [number, number]): Promise<GeocodedPlace> {
    const hits = await this.withinTimeout('place geocoding', () =>
      this.geocoding.reverseGeocode({
        coordinates: point,
        locale: 'en',
        provider: GeocodingProvider.OPENCAGE,
      } as ReverseGeocodeQueryDto),
    );
    return geocodedPlace(hits?.[0]);
  }

  /**
   * The fields of one Region id. The id alone gives the zip (`zip:`), the
   * county FIPS (`county:`) and the state (`state:`, or the first two digits
   * of a county FIPS or place GEOID). The Region store adds the county name
   * (`county:`), the city name (`place:`) and the state of a ZIP. A county is
   * never guessed for a ZIP or a city: either can span counties. When the
   * store fails or is slow, only the fields from the id stay.
   */
  private async regionPlace(id: string): Promise<GeocodedPlace> {
    const fromId = placeOfRegionId(id);
    // The ingest takes `region` as any string: only a well-formed id reaches the store.
    if (!REGION_ID_PATTERN.test(id) || id.startsWith('state:')) return fromId;
    const [region] =
      (await this.withinTimeout('place region lookup', () =>
        this.regions.getSummaries([id]),
      )) ?? [];
    const matches = region?.id === id && id.startsWith(`${region.type}:`);
    return matches ? { ...fromId, ...namesOf(id, region) } : fromId;
  }

  /**
   * `lookup()`, or `undefined` when it throws or takes longer than
   * PLACE_GEOCODE_TIMEOUT_MS. Never throws.
   */
  private async withinTimeout<T>(
    what: string,
    lookup: () => Promise<T>,
  ): Promise<T | undefined> {
    let timer: NodeJS.Timeout | undefined;
    const failed = (error: unknown) => {
      this.logger.debug(`[analytics-event] ${what} failed: ${String(error)}`);
      return undefined;
    };
    try {
      // Caught here, so a lookup that fails after the timeout is not an unhandled rejection.
      const pending = (async () => lookup())().catch(failed);
      const timeout = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), PLACE_GEOCODE_TIMEOUT_MS);
      });
      return await Promise.race([pending, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

/** `[longitude, latitude]`, or `undefined` when missing or out of range. */
function parseCoords(
  coords: SearchPlaceInput['coords'],
): [number, number] | undefined {
  // The v1 DTO checks neither the range nor finiteness (`1e999`).
  if (!coords || coords.length !== 2) return undefined;
  const [lng, lat] = coords;
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return undefined;
  if (Math.abs(lng) > 180 || Math.abs(lat) > 90) return undefined;
  return [lng, lat];
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

/** The Region ids of `region` (a comma list or a list), trimmed, without repeats. */
function regionIdsOf(region: SearchPlaceInput['region']): string[] {
  const values = typeof region === 'string' ? [region] : (region ?? []);
  const ids = values
    .flatMap((r) => String(r).split(','))
    .map((r) => r.trim())
    .filter(Boolean);
  return [...new Set(ids)];
}

/** What a Region id says by itself: `zip:98101`, `county:53033`, `place:5363000`, `state:WA`. */
function placeOfRegionId(id: string): GeocodedPlace {
  const [type, code = ''] = id.split(':', 2);
  const stateOfFips = STATE_CODE_BY_FIPS[code.slice(0, 2)] ?? null;
  switch (type) {
    case 'zip':
      return { ...EMPTY, zip: /^\d{5}$/.test(code) ? code : null };
    case 'county':
      return /^\d{5}$/.test(code)
        ? { ...EMPTY, countyFips: code, state: stateOfFips }
        : EMPTY;
    case 'place':
      return /^\d{7}$/.test(code) ? { ...EMPTY, state: stateOfFips } : EMPTY;
    case 'state':
      return { ...EMPTY, state: /^[A-Z]{2}$/.test(code) ? code : null };
    default:
      return EMPTY;
  }
}

/**
 * What the Region store adds to id `id`: the county name of a `county:`, the
 * city name of a `place:` (the store's `name` without its `, WA` ending, as
 * OpenCage names them), and the state of a `zip:`, which the id cannot give.
 */
function namesOf(id: string, region: RegionSummaryDto): Partial<GeocodedPlace> {
  const name = region.name?.replace(/,\s*[A-Z]{2}$/, '').trim() || null;
  if (id.startsWith('county:')) return { county: name };
  if (id.startsWith('place:')) return { city: name };
  return /^[A-Z]{2}$/.test(region.state ?? '') ? { state: region.state } : {};
}

function distanceOf(distance: SearchPlaceInput['distance']): number | null {
  return typeof distance === 'number' &&
    Number.isFinite(distance) &&
    distance >= 0
    ? distance
    : null;
}

/** Geocoder fields as `GeocodeResponseDto` gives them (OpenCage). */
interface GeocoderHit {
  postcode?: string;
  place?: string;
  county?: string;
  county_fips?: string;
  state_code?: string;
}

/** Keeps only values the contract accepts: a 5-digit zip and a 2-letter state. */
function geocodedPlace(hit: GeocoderHit | undefined): GeocodedPlace {
  if (!hit) return EMPTY;
  const zip = /^\d{5}/.exec(hit.postcode ?? '')?.[0] ?? null;
  const state = /^[A-Za-z]{2}$/.test(hit.state_code ?? '')
    ? (hit.state_code as string).toUpperCase()
    : null;
  return {
    zip,
    city: hit.place?.trim() || null,
    county: hit.county?.trim() || null,
    countyFips: hit.county_fips || null,
    state,
  };
}
