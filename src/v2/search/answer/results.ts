import {
  V2SearchHitDto,
  V2SearchSourceDto,
} from '../dto/v2-search-response.dto';
import { V2ResultDto } from './answer.dto';

type Loose = Record<string, unknown> | null | undefined;

const text = (value: unknown): string =>
  typeof value === 'string' ? value : '';

const firstText = (...values: unknown[]): string =>
  values.map(text).find((v) => v !== '') ?? '';

const addressOf = (address: Loose): string => {
  const a = address ?? {};
  const place = [text(a.state), text(a.postal_code)].filter(Boolean).join(' ');
  return [text(a.address_1), text(a.address_2), text(a.city), place]
    .filter(Boolean)
    .join(', ');
};

const finite = (n: unknown): n is number =>
  typeof n === 'number' && Number.isFinite(n);

/** The map point as `{lat, lng}`, from a GeoJSON point, `{lat, lon}`, `[lng, lat]` or `"lat,lon"`. */
const pointOf = (
  point: unknown,
): { lat: number | null; lng: number | null } => {
  const none = { lat: null, lng: null };
  const pair = (lng: unknown, lat: unknown) =>
    finite(lat) && finite(lng) ? { lat, lng } : none;
  if (Array.isArray(point)) return pair(point[0], point[1]);
  if (typeof point === 'string') {
    const [lat, lon] = point.split(',').map(Number);
    return pair(lon, lat);
  }
  if (point && typeof point === 'object') {
    const p = point as Record<string, unknown>;
    if (Array.isArray(p.coordinates))
      return pair(p.coordinates[0], p.coordinates[1]);
    return pair(p.lon ?? p.lng, p.lat);
  }
  return none;
};

export function toResult(hit: V2SearchHitDto): V2ResultDto {
  const source = (hit._source ?? {}) as Partial<V2SearchSourceDto> &
    Record<string, unknown>;
  const service = (source.service ?? {}) as Loose as Record<string, unknown>;
  const location = (source.location ?? {}) as Loose as Record<string, unknown>;
  const organization = (source.organization ?? {}) as Loose as Record<
    string,
    unknown
  >;
  return {
    id: firstText(source.id, hit._id),
    service_name: firstText(source.name, service.name),
    organization_name: text(organization.name),
    phone: text(source.phone),
    url: text(source.url),
    email: text(source.email),
    schedule: text(source.schedule),
    description: firstText(source.description, service.description),
    eligibility: text(service.eligibility),
    application_process: text(service.application_process),
    address: addressOf(location.physical_address as Loose),
    ...pointOf(location.point),
    ...(hit.distance_miles !== undefined && {
      distance_miles: hit.distance_miles,
    }),
    ...(hit.matched_needs && { matched_needs: hit.matched_needs }),
    ...(hit.group_key !== undefined && { group_key: hit.group_key }),
    ...(hit.folded && { folded: true as const }),
    ...(hit.group_size !== undefined && { group_size: hit.group_size }),
    ...(hit.group_total !== undefined && { group_total: hit.group_total }),
    ...(hit.crisis_pin && { crisis_pin: true as const }),
  };
}
