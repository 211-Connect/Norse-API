import {
  SearchRequest,
  SearchResponse as EsSearchResponse,
} from '@elastic/elasticsearch/lib/api/types';
import {
  SearchPinDto,
  SearchPinsResponseDto,
} from '../dto/search-pins-response.dto';
import { SearchSource } from '../dto/search-response.dto';
import { SearchUtilsService } from '../search-utils.service';

export const SEARCH_PINS_LIMIT = 10_000;

/**
 * Narrows a list request to what a pin needs: no facets, no full documents, and
 * only located resources, which would otherwise use up the limit without a pin.
 */
export const toPinsRequest = (
  request: SearchRequest,
  withServiceId = false,
  withNeeds = false,
): SearchRequest => {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { aggs, _source_excludes, ...rest } = request;

  return {
    ...rest,
    query: {
      bool: {
        must: request.query ? [request.query] : [],
        filter: [{ exists: { field: 'location.point' } }],
      },
    },
    _source: [
      ...(withServiceId ? ['service_id'] : []),
      ...(withNeeds ? ['sune_needs'] : []),
      'service_at_location_id',
      'name',
      'location.point',
      'location.physical_address.address_1',
      'location.physical_address.address_2',
      'location.physical_address.city',
      'location.physical_address.state',
      'location.physical_address.postal_code',
    ],
  };
};

export const toPinsResponse = (
  data: EsSearchResponse<SearchSource>,
  groupKeyOfDoc?: ReadonlyMap<string, string>,
  withServiceId = false,
): SearchPinsResponseDto => {
  const { total: hitsTotal } = data.hits;
  const total =
    typeof hitsTotal === 'number' ? hitsTotal : (hitsTotal?.value ?? 0);
  // Classic search stops counting at the limit, so its total can't exceed it.
  const isCountCut =
    typeof hitsTotal === 'object' && hitsTotal.relation === 'gte';

  const pins = data.hits.hits.flatMap((hit): SearchPinDto[] => {
    const point = SearchUtilsService.parseLocationPoint(
      hit._source?.location?.point,
    );
    // `exists` passes values that don't parse, such as a malformed legacy point.
    if (!point) return [];

    const groupKey = groupKeyOfDoc?.get(hit._id as string);

    return [
      {
        id: hit._id as string,
        ...(withServiceId && {
          service_id:
            (hit._source as { service_id?: string } | undefined)?.service_id ??
            null,
        }),
        service_at_location_id: hit._source?.service_at_location_id ?? null,
        name: hit._source?.name ?? null,
        physical_address: hit._source?.location?.physical_address ?? null,
        coordinates: [point.lon, point.lat],
        ...(groupKey === undefined ? {} : { group_key: groupKey }),
      },
    ];
  });

  return { total, truncated: total > SEARCH_PINS_LIMIT || isCountCut, pins };
};

export type ResponsePin = {
  id: string;
  lat: number;
  lng: number;
  name: string | null;
  service_at_location_id: string | null;
  group_key?: string;
  needs: string[];
};

/**
 * The pins of a search response: one compact entry for every located location
 * of the kept set. `needs` are the need codes the location is tagged with, so a
 * caller can show one need tab without a request.
 */
export const toResponsePins = (
  data: EsSearchResponse<SearchSource & { sune_needs?: string[] }>,
  groupKeyOfDoc?: ReadonlyMap<string, string>,
): ResponsePin[] =>
  data.hits.hits.flatMap((hit): ResponsePin[] => {
    const point = SearchUtilsService.parseLocationPoint(
      hit._source?.location?.point,
    );
    if (!point) return [];
    const groupKey = groupKeyOfDoc?.get(hit._id as string);
    const needs = hit._source?.sune_needs;
    return [
      {
        id: hit._id as string,
        lat: point.lat,
        lng: point.lon,
        name: hit._source?.name ?? null,
        service_at_location_id: hit._source?.service_at_location_id ?? null,
        ...(groupKey === undefined ? {} : { group_key: groupKey }),
        needs: Array.isArray(needs) ? needs : [],
      },
    ];
  });
