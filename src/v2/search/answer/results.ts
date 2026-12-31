import {
  V2CrisisMoreHitDto,
  V2SearchHitDto,
  V2SearchSourceDto,
} from '../dto/v2-search-response.dto';
import { V2CrisisMoreResultDto, V2ResultDto } from './answer.dto';

type Loose = Record<string, unknown> | null | undefined;

const text = (value: unknown): string =>
  typeof value === 'string' ? value : '';

const firstText = (...values: unknown[]): string =>
  values.map(text).find((v) => v !== '') ?? '';

const SOURCE_TEXT = [
  'summary',
  'attribution',
  'tenant_id',
  'service_id',
  'service_at_location_id',
  'service_area_id',
] as const;

const NESTED_TEXT = {
  service: [
    'alert',
    'alert_start_date',
    'alternate_name',
    'description',
    'summary',
  ],
  location: ['name', 'alternate_name', 'description', 'summary'],
  organization: ['id', 'alternate_name', 'description', 'summary'],
} as const;

const ADDRESS_TEXT = [
  'address_1',
  'address_2',
  'city',
  'state',
  'postal_code',
  'country',
  'type',
] as const;

type Block = keyof typeof NESTED_TEXT;
type NestedText = {
  [B in Block as `${B}_${(typeof NESTED_TEXT)[B][number]}`]: string;
};

const textsOf = <F extends string>(
  from: Loose,
  fields: readonly F[],
): Record<F, string> =>
  Object.fromEntries(fields.map((f) => [f, text(from?.[f])])) as Record<
    F,
    string
  >;

const nestedTexts = (blocks: Record<Block, Loose>): NestedText =>
  Object.fromEntries(
    Object.entries(NESTED_TEXT).flatMap(([block, fields]) =>
      fields.map((f) => [`${block}_${f}`, text(blocks[block as Block]?.[f])]),
    ),
  ) as NestedText;

const finite = (n: unknown): n is number =>
  typeof n === 'number' && Number.isFinite(n);

const numberOrNull = (n: unknown): number | null => (finite(n) ? n : null);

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
    id: firstText(hit._id, source.id),
    service_name: firstText(source.name, service.name),
    organization_name: text(organization.name),
    phone: text(source.phone),
    url: text(source.url),
    email: text(source.email),
    schedule: text(source.schedule),
    description: firstText(source.description, service.description),
    eligibility: text(service.eligibility),
    application_process: text(service.application_process),
    address: textsOf(location.physical_address as Loose, ADDRESS_TEXT),
    ...textsOf(source, SOURCE_TEXT),
    ...nestedTexts({ service, location, organization }),
    service_own_name: text(service.name),
    taxonomies: source.taxonomies ?? [],
    taxonomy_names: source.taxonomy_names ?? {},
    facets: { ...source.facets },
    attribute_values: source.attribute_values ?? {},
    priority: numberOrNull(source.priority),
    minimum_age: numberOrNull(source.minimum_age),
    maximum_age: numberOrNull(source.maximum_age),
    pinned: source.pinned === true,
    ...pointOf(location.point),
    ...(finite(hit.distance_miles) && {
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

export const toCrisisMoreResult = (
  hit: V2CrisisMoreHitDto,
): V2CrisisMoreResultDto => ({
  ...toResult(hit),
  in_results: hit.in_results,
});
