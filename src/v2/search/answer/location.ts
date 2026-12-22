import { V2SearchResponseDto } from '../dto/v2-search-response.dto';
import { V2LocationDto } from './answer.dto';

export type PlaceRequest = {
  region?: string[];
  coords?: [number, number];
};

type PlaceAnswer = Pick<
  V2SearchResponseDto,
  'resolved_location' | 'location_used' | 'location_note'
>;

/**
 * The place the search used, always present. `typed_in_query` wins over the
 * request's own region (a typed town replaces a saved place); a sent region
 * wins over sent coords for the name and areas; sent coords give the point.
 */
export function toLocation(
  answer: PlaceAnswer,
  request: PlaceRequest,
): V2LocationDto {
  const typed =
    answer.location_used?.source === 'query'
      ? answer.location_used.region
      : undefined;
  const region = typed ?? answer.resolved_location?.regions?.[0];
  const sentRegion = !!request.region?.length;
  const source: V2LocationDto['source'] = typed
    ? 'typed_in_query'
    : sentRegion
      ? 'region'
      : request.coords
        ? 'coords'
        : 'none';
  const named = source === 'typed_in_query' || source === 'region';
  const used = typed ? [typed] : (answer.resolved_location?.regions ?? []);
  const areas = named ? used.map(({ type, id }) => ({ type, id })) : [];
  const point =
    source !== 'typed_in_query' && request.coords
      ? { lat: request.coords[1], lng: request.coords[0] }
      : named
        ? region?.centroid
        : undefined;
  return {
    name: named && region ? region.name : '',
    source,
    lat: point?.lat ?? null,
    lng: point?.lng ?? null,
    areas,
    ...(answer.location_note && { note: answer.location_note }),
  };
}
