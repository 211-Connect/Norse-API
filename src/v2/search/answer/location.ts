import { RegionSummaryDto } from '../../../region/internal';
import { V2SearchResponseDto } from '../dto/v2-search-response.dto';
import type { TypedPlace } from '../typed-town/detect';
import { V2AnswerLocationDto, V2PlaceDto } from './answer.dto';

export type PlaceRequest = {
  region?: string[];
  coords?: [number, number];
  regions?: ReadonlyMap<string, RegionSummaryDto>;
  lookupFailed?: boolean;
};

type PlaceAnswer = Pick<V2SearchResponseDto, 'location_used' | 'location_note'>;

const nameOf = ({ name, state, type }: TypedPlace): string =>
  type === 'state' || !state || name.endsWith(`, ${state}`)
    ? name
    : `${name}, ${state}`;

const placeOf = (region: TypedPlace, used: boolean): V2PlaceDto => ({
  name: nameOf(region),
  id: region.id,
  type: region.type,
  lat: region.centroid?.lat ?? null,
  lng: region.centroid?.lng ?? null,
  used,
});

const typedPlaces = ({
  location_used,
  location_note,
}: PlaceAnswer): V2PlaceDto[] => [
  ...(location_used?.source === 'query' && location_used.region
    ? [placeOf(location_used.region, true)]
    : []),
  ...(location_note && location_note.reason !== 'replaced'
    ? location_note.options.map((o) => placeOf(o.region, false))
    : []),
];

const replacedPlace = ({
  location_note,
}: PlaceAnswer): Pick<V2AnswerLocationDto, 'replaced'> =>
  location_note?.reason === 'replaced'
    ? { replaced: placeOf(location_note.options[0].region, false) }
    : {};

const selectedPlaces = (
  { region, coords, regions }: PlaceRequest,
  used: boolean,
): V2PlaceDto[] => {
  if (region?.length) {
    return region.map((id) => {
      const found = regions?.get(id);
      return found
        ? placeOf(found, used)
        : { name: '', id, type: '', lat: null, lng: null, used };
    });
  }
  if (!coords) return [];
  const [lng, lat] = coords;
  return [{ name: '', id: '', type: '', lat, lng, used }];
};

/** The places the query named, from the answer, and the place the client sent, from this request. */
export function toLocation(
  answer: PlaceAnswer,
  request: PlaceRequest,
): V2AnswerLocationDto {
  const typed = typedPlaces(answer);
  const selected = selectedPlaces(request, !typed.some((p) => p.used));
  return { typed, selected, ...replacedPlace(answer) };
}
