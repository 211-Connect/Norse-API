import { Injectable, Logger } from '@nestjs/common';

import { GeocodingService } from '../../../geocoding/geocoding.service';
import {
  GeocodingProvider,
  ReverseGeocodeQueryDto,
} from '../../../geocoding/dto/geocoding.dto';
import type {
  GeocodedPlace,
  SearchPlace,
  SearchPlaceInput,
} from './search-event.types';

/** How long the event waits for reverse geocoding before it goes without zip, city, county, county FIPS and state. */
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
 *   county FIPS and state from reverse geocoding that rounded point; with `region`,
 *   `mode: "region"` (the region's zip or county is not read yet); neither,
 *   `null`.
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

  constructor(private readonly geocoding: GeocodingService) {}

  async place(input: SearchPlaceInput): Promise<SearchPlace | null> {
    const distance = distanceOf(input.distance);
    if (hasRegion(input.region)) {
      return { mode: 'region', distance, cell: null, ...EMPTY };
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
    let timer: NodeJS.Timeout | undefined;
    const failed = (error: unknown) => {
      this.logger.debug(
        `[analytics-event] place geocoding failed: ${String(error)}`,
      );
      return undefined;
    };
    try {
      // Caught here, so a lookup that fails after the timeout is not an unhandled rejection.
      const lookup = (async () =>
        this.geocoding.reverseGeocode({
          coordinates: point,
          locale: 'en',
          provider: GeocodingProvider.OPENCAGE,
        } as ReverseGeocodeQueryDto))().catch(failed);
      const timeout = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), PLACE_GEOCODE_TIMEOUT_MS);
      });
      const hits = await Promise.race([lookup, timeout]);
      return geocodedPlace(hits?.[0]);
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

function hasRegion(region: SearchPlaceInput['region']): boolean {
  if (typeof region === 'string') return region.trim().length > 0;
  return Array.isArray(region) && region.some((r) => String(r).trim());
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
