import { SearchUtilsService } from 'src/search/search-utils.service';
import { foldName, type TownResolution, type TypedPlace } from './detect';
import type { AddressHit } from './street';

export const DEFAULT_ADDRESS_DISTANCE_MI = 10;

export interface SearchPlaces {
  regions: readonly TypedPlace[];
  coords?: [number, number];
}

export const regionsOf = (town: TownResolution): TypedPlace[] => {
  if (town.kind === 'none') return [];
  return town.kind === 'apply'
    ? [town.region]
    : town.options.map(({ region }) => region);
};

export function proximityOf({
  regions: [first],
  coords,
}: SearchPlaces): [number, number] | undefined {
  return first?.centroid ? [first.centroid.lng, first.centroid.lat] : coords;
}

export function geocodeText(
  street: readonly string[],
  { regions }: SearchPlaces,
): string {
  const [first] = regions;
  const place = regions.length === 1 ? [first.name] : [];
  return [street.join(' '), ...place, ...(first ? [first.state] : [])].join(
    ', ',
  );
}

const withoutCounty = (name: string): string =>
  foldName(name.replace(/,\s*[A-Za-z]{2}\s*$/, '')).replace(/ county$/, '');

function isIn(hit: AddressHit, region: TypedPlace): boolean {
  if (hit.state_code !== region.state) return false;
  switch (region.type) {
    case 'state':
      return true;
    case 'zip':
      return `zip:${hit.postcode}` === region.id;
    case 'county':
      return withoutCounty(hit.district ?? '') === withoutCounty(region.name);
    default:
      return foldName(hit.place ?? '') === withoutCounty(region.name);
  }
}

export function isNear(
  hit: AddressHit,
  { regions, coords }: SearchPlaces,
): boolean {
  if (regions.length > 0) return regions.some((region) => isIn(hit, region));
  if (!coords) return false;
  const [lng, lat] = coords;
  const [hitLng, hitLat] = hit.coordinates;
  return (
    SearchUtilsService.haversineDistanceMiles(lat, lng, hitLat, hitLng) <=
    DEFAULT_ADDRESS_DISTANCE_MI
  );
}

export function addressPlace(hit: AddressHit): TypedPlace {
  const [lng, lat] = hit.coordinates;
  const street = hit.address.split(',')[0];
  return {
    id: '',
    type: 'address',
    name: hit.place ? `${street}, ${hit.place}` : street,
    state: hit.state_code ?? '',
    centroid: { lat, lng },
  };
}
