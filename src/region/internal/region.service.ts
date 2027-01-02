import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { QueryDslQueryContainer } from '@elastic/elasticsearch/lib/api/types';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { callElasticsearch } from 'src/common/elasticsearch/es-call';
import { isPartialElasticsearchResult } from '../../common/degraded/degraded-scope';
import {
  REGION_SEARCH_DEFAULT_LIMIT,
  RegionDetailDto,
  RegionSearchQueryDto,
  RegionSearchResponseDto,
  RegionSummaryDto,
  RegionType,
  STATE_REGION_TYPES,
  StateRegionDto,
  StateRegionType,
  StateRegionsQueryDto,
  StateRegionsResponseDto,
} from './dto';
import {
  StateRegionSource,
  placesInCountyRequest,
  stateRegionsRequest,
} from './state-regions.query';
import { REGIONS_INDEX, unknownRegionsError } from './region.constants';
import {
  REGION_SUMMARY_FIELDS,
  buildRegionGet,
  buildRegionSearch,
  buildRegionsContaining,
} from './region.query';
import {
  PlaceDetailDto,
  PlaceListDto,
  PlaceListQueryDto,
} from './dto/place.dto';
import { PinCheckRequestDto, PinCheckResponseDto } from './dto/pin-check.dto';
import {
  NearHit,
  TownSource,
  buildPinCheckNearRequest,
  buildPinCheckTownRequest,
  readPinCheck,
} from './pin-check';
import {
  encodePlaceCursor,
  placeDetail,
  placeListRequest,
  placeLookupRequest,
  placeSummary,
  PlaceSource,
} from './place.query';

interface RegionSource {
  id?: string;
  type?: RegionType;
  name?: string;
  state?: string;
  /** GeoJSON position, [lng, lat], as the Dagster loader writes it. */
  centroid?: [number, number] | null;
  fips?: string | null;
  zip?: string | null;
  aliases?: string[];
  geometry?: Record<string, unknown>;
  /** `{ text, url }` on states, counties and ZIPs; seed provenance on places. */
  attribution?: Record<string, unknown> | null;
}

/** A Region and its raw name and aliases, for matching names typed in a query. */
export interface NamedRegion {
  region: RegionSummaryDto;
  names: string[];
}

/** Name slices (folded) and ZIP codes to look up. */
export interface NameSlices {
  names: string[];
  zips: string[];
}

const NAMED_IN_TYPES: RegionType[] = ['place', 'county', 'zip'];
const NAMED_IN_LIMIT = 100;

/** A forward-geocoding hit, as `GeocodeResponseDto` carries it. */
export interface GeocodeHit {
  /** `[lng, lat]`. */
  coordinates: [number, number];
  place_type?: string[];
  /** The hit's own name: `Seattle`, `King County`, `98101`. */
  name?: string;
  /** US state code; the Mapbox mapper sets it. */
  state_code?: string;
}

@Injectable()
export class RegionService {
  private readonly logger = new Logger(RegionService.name);

  constructor(private readonly elasticsearch: ElasticsearchService) {}

  async search(query: RegionSearchQueryDto): Promise<RegionSearchResponseDto> {
    const request = buildRegionSearch({
      q: query.q,
      types: query.types,
      states: query.states,
      limit: query.limit ?? REGION_SEARCH_DEFAULT_LIMIT,
    });
    if (request === null) return { items: [] };

    const result = await this.call('search', () =>
      this.elasticsearch.search<RegionSource>(request),
    );
    return {
      items: result.hits.hits.map((hit) => toSummary(hit._source ?? {})),
    };
  }

  /**
   * Place, county and ZIP Regions in `states` that a name slice or ZIP names.
   * Name slices match the Region name as a phrase and the aliases exactly;
   * the caller compares the names exactly. No slices or no states: no call.
   */
  async namedIn(
    slices: NameSlices,
    states: readonly string[],
  ): Promise<NamedRegion[]> {
    if (states.length === 0) return [];
    if (slices.names.length === 0 && slices.zips.length === 0) return [];
    const should: QueryDslQueryContainer[] = [
      ...slices.names.map((name) => ({ match_phrase: { name } })),
      ...(slices.names.length > 0
        ? [{ terms: { aliases: slices.names } }]
        : []),
      ...(slices.zips.length > 0 ? [{ terms: { zip: slices.zips } }] : []),
    ];
    const result = await this.call('named in', () =>
      this.elasticsearch.search<RegionSource>({
        index: REGIONS_INDEX,
        size: NAMED_IN_LIMIT,
        _source: [...REGION_SUMMARY_FIELDS, 'aliases'],
        query: {
          bool: {
            filter: [
              { terms: { type: NAMED_IN_TYPES } },
              { terms: { state: [...states] } },
            ],
            should,
            minimum_should_match: 1,
          },
        },
      }),
    );
    if (result.timed_out || (result._shards?.failed ?? 0) > 0) {
      throw new Error('Region named in: partial reply');
    }
    return result.hits.hits.map((hit) => {
      const source = hit._source ?? {};
      return {
        region: toSummary(source),
        names: [source.name, ...(source.aliases ?? [])].filter(
          (name): name is string => typeof name === 'string',
        ),
      };
    });
  }

  /**
   * For each pin: the places its address names and whether one is within
   * `town_within_m`, and whether the pin is within `zip_within_m` of its ZIP
   * (ISS-3043). Two searches per batch, none when no pin has a town or a ZIP.
   */
  async checkPins(body: PinCheckRequestDto): Promise<PinCheckResponseDto> {
    const pins = body.pins;
    const townRequest = buildPinCheckTownRequest(pins);
    const townHits = townRequest
      ? (
          await this.call('pin check towns', () =>
            this.elasticsearch.search<TownSource>(townRequest),
          )
        ).hits.hits.map((hit) => hit._source ?? {})
      : [];
    const towns = readPinCheck.towns(pins, townHits);

    const nearRequest = buildPinCheckNearRequest(pins, towns, {
      townWithinM: body.town_within_m,
      zipWithinM: body.zip_within_m,
    });
    const nearHits: NearHit[] = nearRequest
      ? (
          await this.call('pin check', () =>
            this.elasticsearch.search<{ id?: string }>(nearRequest),
          )
        ).hits.hits.map((hit) => ({
          id: hit._source?.id ?? '',
          matched: (hit.matched_queries as string[] | undefined) ?? [],
        }))
      : [];
    return { results: readPinCheck.results(pins, towns, nearHits) };
  }

  async listPlaces(query: PlaceListQueryDto): Promise<PlaceListDto> {
    const limit = query.limit ?? 25;
    const result = await this.call('place list', () =>
      this.elasticsearch.search<PlaceSource>(placeListRequest(query)),
    );
    const hits = result.hits.hits.slice(0, limit);
    const last = hits[hits.length - 1]?._source;
    return {
      items: hits.map((hit) => placeSummary(hit._source!)),
      next_cursor:
        result.hits.hits.length > limit && last
          ? encodePlaceCursor(query.state, last.slug, last.id)
          : null,
    };
  }

  /**
   * Every county and/or place of a state, sorted by name, for picking which
   * Regions get SEO landing pages. Each place carries the county containing
   * its centroid: one search per county (the read-only Elasticsearch guard
   * rejects `_msearch`), a few at a time.
   */
  async listByState(
    query: StateRegionsQueryDto,
  ): Promise<StateRegionsResponseDto> {
    const types = query.types ?? [...STATE_REGION_TYPES];
    const wantPlaces = types.includes('place');
    const searchTypes: StateRegionType[] = wantPlaces
      ? ['county', 'place']
      : ['county'];
    const result = await this.call('state list', () =>
      this.elasticsearch.search<StateRegionSource>(
        stateRegionsRequest(query.state, searchTypes),
      ),
    );
    const sources = result.hits.hits
      .map((hit) => hit._source)
      .filter((source): source is StateRegionSource => !!source);
    const counties = sources.filter((s) => s.type === 'county');

    const countyOf = new Map<string, string>();
    if (wantPlaces) {
      await forEachLimited(counties, STATE_LIST_CONCURRENCY, async (county) => {
        const inCounty = await this.call('places in county', () =>
          this.elasticsearch.search<{ id: string }>(
            placesInCountyRequest(query.state, county.id),
          ),
        );
        for (const hit of inCounty.hits.hits) {
          if (hit._source?.id) countyOf.set(hit._source.id, county.id);
        }
      });
    }

    const items: StateRegionDto[] = sources
      .filter((s) => types.includes(s.type))
      .map((s) =>
        s.type === 'place'
          ? {
              id: s.id,
              type: s.type,
              name: s.name,
              state: s.state,
              ...(s.slug ? { slug: s.slug } : {}),
              ...(s.place_type ? { place_type: s.place_type } : {}),
              county_id: countyOf.get(s.id) ?? null,
            }
          : { id: s.id, type: s.type, name: s.name, state: s.state },
      )
      .sort(
        (a, b) =>
          a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) ||
          a.id.localeCompare(b.id),
      );
    return { items };
  }

  async getPlace(slug: string): Promise<PlaceDetailDto> {
    const result = await this.call('place lookup', () =>
      this.elasticsearch.search<PlaceSource>(placeLookupRequest(slug)),
    );
    const source = result.hits.hits[0]?._source;
    if (!source) throw new NotFoundException(`Place ${slug} not found`);
    return placeDetail(source);
  }

  async get(id: string): Promise<RegionDetailDto> {
    const result = await this.call('lookup', async () => {
      const reply = await this.elasticsearch.search<RegionSource>(
        buildRegionGet(id),
      );
      if (!reply.hits.hits.length && isPartialElasticsearchResult(reply)) {
        throw new Error('partial reply');
      }
      return reply;
    });
    const source = result.hits.hits[0]?._source;
    if (!source) throw new NotFoundException(`Region ${id} not found`);

    const detail: RegionDetailDto = {
      ...toSummary(source),
      geometry: source.geometry ?? {},
    };
    if (source.fips) detail.fips = source.fips;
    if (source.zip) detail.zip = source.zip;
    // Places keep their seed provenance (a second copy of the boundary) here.
    const { text, url } = source.attribution ?? {};
    if (typeof text === 'string') {
      detail.attribution = { text, ...(typeof url === 'string' && { url }) };
    }
    return detail;
  }

  /**
   * The Regions in the order asked, or a 400 naming every id with no Region
   * (the same answer `assertExist` gives).
   */
  async getSummaries(ids: readonly string[]): Promise<RegionSummaryDto[]> {
    if (ids.length === 0) return [];
    const byId = await this.findSummaries(ids);
    const unknown = ids.filter((id) => !byId.has(id));
    if (unknown.length > 0) throw unknownRegionsError(unknown);
    return ids.map((id) => byId.get(id)!);
  }

  /** The Regions that exist, by id. An id with no Region is left out. */
  async findSummaries(
    ids: readonly string[],
  ): Promise<Map<string, RegionSummaryDto>> {
    if (ids.length === 0) return new Map();
    const byId = await this.mget(ids);
    return new Map([...byId].map(([id, source]) => [id, toSummary(source)]));
  }

  /**
   * The Region a geocoder hit is an area of, or null when the hit is a point
   * or has no Region of its own — the caller then searches it with `coords`
   * and a radius. Never widens to a larger Region. See docs/area-search.md.
   */
  async regionOf(hit: GeocodeHit): Promise<RegionSummaryDto | null> {
    const placeType = hit.place_type?.[0];
    const name = hit.name?.trim();

    // A state and a ZIP name their Region outright.
    if (placeType === 'region') {
      return hit.state_code ? this.find(`state:${hit.state_code}`) : null;
    }
    if (placeType === 'postcode') {
      return name && /^\d{5}$/.test(name) ? this.find(`zip:${name}`) : null;
    }

    const type =
      placeType === 'district'
        ? 'county'
        : placeType === 'place'
          ? 'place'
          : undefined;
    if (!type || !hit.state_code || !Array.isArray(hit.coordinates)) {
      return null;
    }

    const result = await this.call('containing', () =>
      this.elasticsearch.search<RegionSource>(
        buildRegionsContaining(hit.coordinates, type),
      ),
    );
    const candidates = result.hits.hits
      .map((h) => h._source ?? {})
      .filter((source) => source.state === hit.state_code);
    // A city's point can sit inside a neighbouring place or CDP, so a place
    // must also carry the hit's name. A county is whichever contains it.
    const match =
      type === 'place'
        ? candidates.find((source) => sameName(source, name))
        : candidates[0];
    return match ? toSummary(match) : null;
  }

  private async find(id: string): Promise<RegionSummaryDto | null> {
    const source = (await this.mget([id])).get(id);
    return source ? toSummary(source) : null;
  }

  private async mget(
    ids: readonly string[],
  ): Promise<Map<string, RegionSource>> {
    const docs = await this.readDocs(ids, REGION_SUMMARY_FIELDS);
    const byId = new Map<string, RegionSource>();
    for (const doc of docs) {
      if ('found' in doc && doc.found && doc._source) {
        byId.set(doc._id, doc._source);
      }
    }
    return byId;
  }

  /** A document ES could not read is a 502, never an id with no Region. */
  private async readDocs(ids: readonly string[], source: string[] | false) {
    const result = await this.call('check', async () => {
      const reply = await this.elasticsearch.mget<RegionSource>({
        index: REGIONS_INDEX,
        ids: [...ids],
        _source: source,
      });
      if (reply.docs.some((doc) => 'error' in doc)) {
        throw new Error('partial reply');
      }
      return reply;
    });
    return result.docs;
  }

  /**
   * A 400 naming every id with no Region. ES answers an `indexed_shape` on a
   * missing id with its own 400, which would otherwise surface as a 502.
   */
  async assertExist(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const docs = await this.readDocs(ids, false);
    const found = new Set(
      docs.filter((d) => 'found' in d && d.found).map((d) => d._id),
    );
    const unknown = ids.filter((id) => !found.has(id));
    if (unknown.length > 0) throw unknownRegionsError(unknown);
  }

  private call<T>(what: string, run: () => Promise<T>): Promise<T> {
    return callElasticsearch(
      { label: `Region ${what}`, logger: this.logger },
      run,
    );
  }
}

/** Searches in flight at once when listing a state's places by county. */
const STATE_LIST_CONCURRENCY = 8;

async function forEachLimited<T>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await run(items[next++]);
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
}

/** Lower case, no accents, single spaces: `Coeur d'Alene` = `coeur d'alene`. */
function normalizeName(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** The place's name or Census alias (`Aberdeen city`) is the hit's name. */
function sameName(source: RegionSource, name: string | undefined): boolean {
  if (!name) return false;
  const wanted = normalizeName(name);
  return [source.name, ...(source.aliases ?? [])].some(
    (candidate) =>
      typeof candidate === 'string' && normalizeName(candidate) === wanted,
  );
}

function toSummary(source: RegionSource): RegionSummaryDto {
  const [lng, lat] = source.centroid ?? [];
  return {
    id: source.id ?? '',
    type: source.type as RegionType,
    name: source.name ?? '',
    state: source.state ?? '',
    ...(typeof lat === 'number' && typeof lng === 'number'
      ? { centroid: { lat, lng } }
      : {}),
  };
}
