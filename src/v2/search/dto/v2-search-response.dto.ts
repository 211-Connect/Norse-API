import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import {
  DocumentFacets,
  OrganizationDto,
  PhysicalAddressDto,
  SearchResponseDto,
  ServiceDto,
  TaxonomyDto,
} from '../../../search/dto/search-response.dto';
import { ShardsInfo } from '../../../search/types';
import { LatLngDto } from 'src/region/internal';
import {
  CONTRACT_TYPES,
  Placement,
  PLACEMENTS,
  QUESTION_KINDS,
} from '../../rules/contract';
import type { QuestionKind } from '../../rules/types';

// The v1 response DTOs describe the v1 document and feed the frontend SDK, so
// they stay as they are. The classes below describe what /v2/search returns,
// checked against real answers. They feed the standalone v2 OpenAPI document
// (`npm run openapi:v2-search`) only.

export const V2_REGION_TYPES = ['place', 'county', 'zip'] as const;
export type V2RegionType = (typeof V2_REGION_TYPES)[number];

export class V2RegionDto {
  @ApiProperty({ example: 'place:5367000' }) id: string;
  @ApiProperty({ enum: V2_REGION_TYPES }) type: V2RegionType;
  @ApiProperty({ example: 'Spokane' }) name: string;
  @ApiProperty({
    example: 'WA',
    description: 'Postal code of the state.',
  })
  state: string;

  @ApiPropertyOptional({
    type: LatLngDto,
    description:
      'A representative point. The search does not use it as `coords`.',
  })
  centroid?: LatLngDto;
}

export class V2TaxonomyDto extends TaxonomyDto {
  @ApiProperty({ type: [String], description: 'Earlier AIRS/211 codes.' })
  old_codes?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: 'Other names for the term.',
  })
  use_references?: string[];

  @ApiPropertyOptional({
    description: 'Related terms: a code and a name each.',
    type: 'array',
    items: {
      type: 'object',
      properties: { code: { type: 'string' }, name: { type: 'string' } },
    },
  })
  see_also_references?: { code: string; name: string }[];
}

export class V2PhysicalAddressDto extends PhysicalAddressDto {
  @ApiPropertyOptional({ example: 'physical' })
  type?: string;
}

export class V2PointDto {
  @ApiProperty({ enum: ['Point'] })
  type: 'Point';

  @ApiProperty({
    type: [Number],
    minItems: 2,
    maxItems: 2,
    description: 'Longitude, then latitude.',
  })
  coordinates: [number, number];
}

export class V2LocationDto {
  @ApiProperty()
  name: string;

  @ApiProperty({ nullable: true })
  alternate_name?: string | null;

  @ApiProperty({ nullable: true })
  description?: string | null;

  @ApiProperty({ nullable: true })
  summary?: string | null;

  @ApiProperty({
    type: V2PointDto,
    nullable: true,
    description: 'GeoJSON point.',
  })
  point?:
    | V2PointDto
    | { lat: number; lon: number }
    | [number, number]
    | string
    | null;

  @ApiProperty({ type: V2PhysicalAddressDto, nullable: true })
  physical_address?: V2PhysicalAddressDto | null;
}

export class V2SearchSourceDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ format: 'uuid' })
  service_at_location_id: string;

  @ApiProperty({ format: 'uuid' })
  service_id?: string;

  @ApiProperty({ format: 'uuid', nullable: true })
  service_area_id?: string | null;

  @ApiProperty({ format: 'uuid' })
  tenant_id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ nullable: true })
  description?: string | null;

  @ApiProperty({ nullable: true })
  summary?: string | null;

  @ApiProperty({ nullable: true })
  phone?: string | null;

  @ApiProperty({ nullable: true })
  url?: string | null;

  @ApiProperty({ nullable: true })
  email?: string | null;

  @ApiProperty({ nullable: true })
  schedule?: string | null;

  @ApiProperty({ type: ServiceDto })
  service: ServiceDto;

  @ApiProperty({ type: V2LocationDto })
  location: V2LocationDto;

  @ApiProperty({ type: OrganizationDto })
  organization: OrganizationDto;

  @ApiProperty({ type: [V2TaxonomyDto] })
  taxonomies: V2TaxonomyDto[];

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'Per-document facet values. Often empty.',
  })
  facets: DocumentFacets;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'Taxonomy code to display names, per language. Often empty.',
  })
  taxonomy_names?: Record<string, unknown>;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'Tenant attribute values. Often empty.',
  })
  attribute_values?: Record<string, unknown>;

  @ApiProperty({ type: Number, nullable: true })
  minimum_age?: number | null;

  @ApiProperty({ type: Number, nullable: true })
  maximum_age?: number | null;

  @ApiProperty()
  priority: number;

  @ApiProperty()
  pinned: boolean;

  @ApiProperty({
    description: 'Source of the listing, for example a 211 name.',
  })
  attribution?: string;
}

export class V2SearchHitDto {
  @ApiProperty({ example: 'hybrid_search_resources_en_v1' })
  _index: string;

  @ApiProperty()
  _id?: string;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Relevance score. null on a text search (the hybrid ranking sorts on a script). A number on a browse (no text).',
  })
  _score?: number | null;

  @ApiProperty({ type: V2SearchSourceDto })
  _source?: V2SearchSourceDto;

  @ApiPropertyOptional({
    type: 'array',
    items: { oneOf: [{ type: 'number' }, { type: 'string' }] },
    description:
      'Sort values. Present on a browse (no text): a number, then the result id.',
  })
  sort?: (number | string)[] | null;

  @ApiPropertyOptional({
    type: [String],
    description:
      'Need codes sent in `needs` that this service matches, in sent order. Present only when the request sent `needs`.',
  })
  matched_needs?: string[];

  @ApiPropertyOptional({
    type: Number,
    deprecated: true,
    description:
      'Equal to `group_size` - 1. Use `group_size`. When the other locations could not be read, it counts the copies seen in the ranking and no followers come back.',
  })
  also_at_count?: number;

  @ApiPropertyOptional({
    type: String,
    description:
      'Opaque id, the same on every hit of one service in a folded response. Present when `grouped_by` is `service`. Never holds names. One group can hold hits with different `service_id`s: copies with the same service name, organization and summary fold together. Do not group by `service_id` and expect the same groups.',
  })
  group_key?: string;

  @ApiPropertyOptional({
    type: Boolean,
    description:
      'Followers only: always true when present: another location of the service of the leader hit before it. Absent on a leader.',
  })
  folded?: true;

  @ApiPropertyOptional({
    type: Boolean,
    description:
      'Always true when present: the hit is one of the crisis pins, pinned to the top because the search shows the crisis popup or the caller sent urgency U-0. Absent on every other hit and on every search without crisis pins.',
  })
  crisis_pin?: true;

  @ApiPropertyOptional({
    type: Number,
    description:
      "Miles from the hit's map point to the searched area's outline (0 inside it), one decimal. Present only on an area search (`region`) and only when the hit has a map point.",
  })
  distance_miles?: number;

  @ApiPropertyOptional({
    type: Number,
    description:
      'Leaders only: locations of the group in this response (the leader and its followers). Absent when the other locations could not be read (the answer is then marked partial); absent never means 1.',
  })
  group_size?: number;

  @ApiPropertyOptional({
    type: Number,
    description:
      'Leaders only, and only when the follower cap or the page size cut followers: locations of the group that passed the follower rules, the leader included. Larger than `group_size`. So the service is also offered at `group_total - 1` other locations; with `followers_per_service=0` none of them is in the response. It is not every location of the service: with `coords` and no `distance`, only locations within 50 miles of `coords` (and locations with no map point) count, and every request filter applies. Absent with `group_size` present: every location that passed is in the response, and `group_size` counts them (with `followers_per_service=0`, `group_size` 1 means no other location passed). Absent with the answer marked partial: the other locations could not be read, which never means none.',
  })
  group_total?: number;
}

export class V2HitsTotalDto {
  @ApiProperty({ example: 29127 })
  value: number;

  @ApiProperty({ enum: ['eq', 'gte'] })
  relation: string;
}

export class V2SearchHitsDto {
  @ApiProperty({ type: V2HitsTotalDto })
  total?: V2HitsTotalDto | number;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'null on a text search; the top score on a browse.',
  })
  max_score?: number | null;

  @ApiProperty({ type: [V2SearchHitDto] })
  hits: V2SearchHitDto[];
}

export class V2SearchBodyDto {
  @ApiProperty({ description: 'Elasticsearch time in ms.' })
  took: number;

  @ApiProperty()
  timed_out: boolean;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'Elasticsearch shard counts.',
  })
  _shards: ShardsInfo;

  @ApiProperty({ type: V2SearchHitsDto })
  hits: V2SearchHitsDto;
}

export class V2FacetNameDto {
  @ApiProperty()
  en: string;

  @ApiProperty()
  locale: string;
}

export class V2FacetValueDto extends V2FacetNameDto {
  @ApiProperty()
  doc_count: number;
}

export class V2FacetDto {
  @ApiProperty()
  key: string;

  @ApiProperty({ type: V2FacetNameDto })
  name: V2FacetNameDto;

  @ApiProperty({ type: [V2FacetValueDto] })
  values: V2FacetValueDto[];
}

export class V2ErrorItemDto {
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'limit',
    description:
      'The request parameter at fault. null when no single parameter is at fault.',
  })
  parameter: string | null;

  @ApiProperty({
    example: 'invalid_value',
    description:
      'Stable machine code: `invalid_value`, `unknown_parameter`, `missing`, `repeated`, `unsupported_value`, `too_long`; with no parameter, the HTTP status name in lower case (`not_found`, `internal_server_error`).',
  })
  code: string;

  @ApiProperty({ example: 'limit must not be less than 25' })
  message: string;
}

/** Error body of the global exception filter, as the 400 answers show it. */
export class V2ErrorDto {
  @ApiProperty({ example: 400 })
  status: number;

  @ApiProperty({
    oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
    description:
      'One message, or a list when several validators failed (for example `limit must not be less than 25`).',
  })
  message: string | string[];

  @ApiProperty({
    type: [V2ErrorItemDto],
    description:
      'One item per problem, each naming its parameter. `status` and `message` stay as they were.',
  })
  errors: V2ErrorItemDto[];

  @ApiProperty({ example: '/v2/search?query=food' })
  path: string;

  @ApiProperty({ example: 'GET' })
  method: string;

  @ApiPropertyOptional({
    description: 'The tenant id. Absent when the tenant header failed.',
  })
  tenant?: string;
}

export class V2IntentUrgencyDto {
  @ApiProperty({ enum: ['U-0', 'U-1', 'U-2', 'U-3', 'U-4', 'U-X'] })
  value: string;

  @ApiProperty({ enum: ['caller', 'inferred', 'default'] })
  source: 'caller' | 'inferred' | 'default';

  @ApiProperty({ enum: ['use', 'ask', 'drop'] })
  state: 'use' | 'ask' | 'drop';
}

export class V2IntentNeedDto {
  @ApiProperty({ example: 'N-HOU-02', description: 'SUNE need code.' })
  value: string;

  @ApiProperty({ enum: ['caller', 'inferred'] })
  source: 'caller' | 'inferred';

  @ApiProperty({
    enum: ['use', 'ask'],
    description: '`use` boosts results. `ask` is offered as a question option.',
  })
  state: 'use' | 'ask';

  @ApiPropertyOptional({ description: 'Model score; inferred needs only.' })
  confidence?: number;

  @ApiPropertyOptional({
    description:
      'The spoken description of the need (ADR 0039 Decision 31), same text as `description` on a question option. Absent when there is no text in the language of the request (English only today).',
  })
  description?: string;

  @ApiProperty({
    type: V2IntentUrgencyDto,
    description:
      'How urgent this need is. Today every need carries the same value as the request-level `intent.urgency`; a per-need classifier will set it later.',
  })
  urgency: V2IntentUrgencyDto;
}

export class V2IntentTaxonomyDto {
  @ApiProperty({ example: 'BD-1800', description: 'HSIS taxonomy code.' })
  value: string;

  @ApiProperty({ enum: ['caller'] })
  source: 'caller';
}

export class V2IntentDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The typed query when it is a string with text, else null.',
  })
  query: string | null;

  @ApiPropertyOptional({
    type: [V2IntentTaxonomyDto],
    description:
      'The `taxonomy` codes the request sent, as sent (not expanded to child codes). Absent when none were sent.',
  })
  taxonomy?: V2IntentTaxonomyDto[];

  @ApiProperty({ type: [V2IntentNeedDto] })
  needs: V2IntentNeedDto[];

  @ApiProperty({ type: V2IntentUrgencyDto })
  urgency: V2IntentUrgencyDto;
}

/** One answer. A pick adds `value` to the URL parameter `parameter` (ADR 0039 Decision 55). */
export class V2QuestionOptionDto {
  @ApiProperty({ example: 'Help paying rent' })
  label: string;

  @ApiPropertyOptional({
    example: 'You may be behind on rent, or you got an eviction notice.',
    description:
      'Need options only: the spoken description of the need (ADR 0039 Decision 31), for the tenant and language of the request. Absent on urgency and emergency options, and when there is no text in that language (English only today).',
  })
  description?: string;

  @ApiProperty({
    enum: ['needs', 'not_needed', 'urgency'],
    nullable: true,
    description:
      'The URL parameter that a pick of this option adds. One question can mix kinds. null (with value null): the pick writes nothing to the URL (no option uses it today).',
  })
  parameter: 'needs' | 'not_needed' | 'urgency' | null;

  @ApiProperty({
    nullable: true,
    example: 'N-HOU-02',
    description:
      'The value added to that parameter, for example N-HOU-02 or U-0; null when parameter is null.',
  })
  value: string | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Services that match this option; null when the server did not count (all urgency options, and need options when no count ran). A counted option keeps its number, 0 included.',
  })
  // Optional in TS only: the rules engine's finalize always sets it (null when not counted).
  results_count?: number | null;

  @ApiPropertyOptional({
    description:
      'Broaden and urgency questions only. Broaden: true when the option is a need the search already uses; show it ticked; it counts as picked when the person applies the question, and unticking it sends the need in not_needed. Urgency: true on the urgency level the model guessed; on `urgency_ask` the search does not use the guess until the person picks an option.',
  })
  preselected?: boolean;

  @ApiPropertyOptional({
    description:
      'Area questions only: true when the model is not confident of this option. Show it behind "Show more"; a picked option always shows. Never set while a danger signal is on. Absent for every other option.',
  })
  secondary?: boolean;

  @ApiPropertyOptional({
    enum: ['U-1'],
    description:
      'Need options only, optional. When the person picks this option, also send `urgency` with this value (help today). Absent for most options; old callers can ignore it.',
  })
  urgency?: 'U-1';
}

export class V2HotlineDto {
  @ApiProperty()
  label: string;

  @ApiProperty()
  number: string;
}

/** An open string in the schema, so a generated client accepts a new value. */
const knownValues = (values: readonly string[]): string =>
  ` Known values: ${values.map((value) => `\`${value}\``).join(', ')}.`;

export class V2QuestionDto {
  @ApiProperty({
    type: String,
    description:
      'What the question asks. With `about` it names the question, so a client never reads an id: `emergency`; `urgency_ask` or `urgency_confirm`; `start` (which need area, nothing known yet); `spread` (which need area, for a word with several meanings); `no_match` (which need area, after no good result); `area` (which kind of help inside the area in `about`); `broaden` (more kinds inside the area in `about`, or every need area when `about` is empty). The same kind and about give the same question in every search. `kind` can get new values: a client that does not know one shows the question from `stem`, the option labels and `parameter=value`, or shows the results; it never skips a question with `hotlines`.' +
      knownValues(QUESTION_KINDS),
  })
  kind: QuestionKind;
  @ApiProperty({
    type: String,
    description:
      'The need area (Tier 1 code) that `area` and `broaden` questions are about; an empty string for every other question and for `broaden` of all areas.',
  })
  about: string;
  @ApiProperty({
    type: String,
    description:
      'What it asks about: `emergency`, `urgency` or `need`. `type` can get new values: a client that does not know one shows the question from `stem`, the option labels and `parameter=value`, or shows the results; it never skips a question with `hotlines`.' +
      knownValues(CONTRACT_TYPES),
  })
  type: string;
  @ApiProperty({
    enum: PLACEMENTS,
    description:
      'Where it shows: popup over everything; the find page before results; the refine card beside results.',
  })
  placement: Placement;
  @ApiProperty() stem: string;
  @ApiProperty({
    type: [V2QuestionOptionDto],
    description:
      'Emergency question: "Yes" adds `urgency=U-0`; the two "No, I am safe" answers add `urgency=U-1` (help today) or `urgency=U-2` (help within a week); empty for a caller `urgency=U-0`.',
  })
  options: V2QuestionOptionDto[];
  @ApiProperty() multi_select: boolean;
  @ApiProperty() allow_other: boolean;
  @ApiProperty({
    description:
      "Flag only. The Norse UI draws no 'None of these' button and ignores it (Lucas, 2026-11-23); it stays in the contract for other clients.",
  })
  none_of_these: boolean;
  @ApiPropertyOptional({
    type: [V2HotlineDto],
    description:
      'Emergency question only: the numbers to show, in display order (tenant numbers, else 988 and 911). A safe urgency answer (U-1 to U-4) removes the question and its numbers. One tap calls a number. A question with `hotlines` is a safety question and is always `questions[0]`: test for `hotlines`, not for the word `emergency`.',
  })
  hotlines?: V2HotlineDto[];
}

export class V2NoticeDto {
  @ApiProperty({ enum: ['may_not_match'] })
  kind: 'may_not_match';

  @ApiProperty() text: string;
}

export class V2ClarificationDto {
  @ApiProperty() rules_version: string;

  @ApiProperty({
    type: [V2QuestionDto],
    description:
      'A client can show any question without knowing its `kind`: show `stem` and the option labels, and send `parameter=value` for each pick. When a question has `hotlines`, also show its numbers. Ranked. At most 2 with placement `before_results` (one time question and one need question) per answer; questions with placement `with_results` have no cap. The API keeps no count across answers: a client sets its own limit on the questions one person gets. With `clarify=step` the list has at most one question.',
  })
  questions: V2QuestionDto[];

  @ApiPropertyOptional({
    type: V2NoticeDto,
    description:
      'Set only when the text has no clear need and the hits do not hold the query words (rule R5): the results may not match.',
  })
  notice?: V2NoticeDto;

  @ApiPropertyOptional({
    type: V2HotlineDto,
    description:
      'A number to call. Set when the search has no results (weak match or zero results) and in rule R5.',
  })
  phone_line?: V2HotlineDto;
}

export class V2LocationUsedDto {
  @ApiProperty({
    enum: ['query', 'request', 'none'],
    description:
      '`query`: a place typed in the query set the area. `request`: the caller sent `region` or `coords`. `none`: neither.',
  })
  source: 'query' | 'request' | 'none';

  @ApiPropertyOptional({
    type: V2RegionDto,
    description: 'The Region applied. Only with source `query`.',
  })
  region?: V2RegionDto;

  @ApiPropertyOptional({
    description: 'The words of the query that named the place.',
  })
  matched_text?: string;

  @ApiPropertyOptional({
    enum: [true],
    description:
      'Set when the typed-place lookup failed: the search ran without a typed place. Absent when it ran.',
  })
  town_lookup_failed?: true;
}

export class V2LocationOptionDto {
  @ApiProperty({ type: V2RegionDto }) region: V2RegionDto;
  @ApiProperty({ description: 'The words of the query that named it.' })
  matched_text: string;
}

export class V2LocationNoteDto {
  @ApiProperty({ enum: ['offer'] }) type: 'offer';

  @ApiProperty({
    enum: ['weak_match', 'several_places'],
    description:
      '`weak_match`: a common word may name a place. `several_places`: the query names more than one place. The search area is not changed.',
  })
  reason: 'weak_match' | 'several_places';

  @ApiProperty({ type: [V2LocationOptionDto] })
  options: V2LocationOptionDto[];
}

/**
 * Draft until the v2 ADR (ISS-2493). No top-level emergency block: the
 * emergency is only the emergency question in `clarification` (ADR 0039
 * Decision 54).
 */
export class V2PinDto {
  @ApiProperty({ description: 'Document id, the same `_id` as a hit.' })
  id: string;

  @ApiProperty({ description: 'Latitude.' })
  lat: number;

  @ApiProperty({ description: 'Longitude.' })
  lng: number;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Service name of the location, so a group-pin popup lists names for locations whose card is not loaded yet.',
  })
  name: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'The location id a result page and a pin click use (`service_at_location_id` of the hit). `null` when the document has none.',
  })
  service_at_location_id: string | null;

  @ApiProperty({
    required: false,
    description:
      'Pins and hits with the same `group_key` are locations of one service. Present on a folded search.',
  })
  group_key?: string;

  @ApiProperty({
    type: [String],
    description:
      'The need codes (Tier 1 and Tier 2) the location is tagged with. A caller shows the pins of one need tab by keeping the entries that hold its code.',
  })
  needs: string[];
}

export class V2SearchPinDto {
  @ApiProperty({ description: 'Document id, the same `_id` as a hit.' })
  id: string;

  @ApiProperty({
    type: String,
    nullable: true,
    required: false,
    description:
      'The service this location belongs to. Pins that share it are copies of one service.',
  })
  service_id?: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The location id a result page and a pin click use.',
  })
  service_at_location_id: string | null;

  @ApiProperty({ type: String, nullable: true })
  name: string | null;

  @ApiProperty({ type: PhysicalAddressDto, nullable: true })
  physical_address: PhysicalAddressDto | null;

  @ApiProperty({ description: 'Latitude.' })
  lat: number;

  @ApiProperty({ description: 'Longitude.' })
  lng: number;

  @ApiProperty({
    required: false,
    description:
      'Pins and hits with the same `group_key` are locations of one service. Present on a folded search.',
  })
  group_key?: string;
}

export class V2SearchPinsResponseDto {
  @ApiProperty({ description: 'Located documents matching the search.' })
  total: number;

  @ApiProperty({ description: 'Whether matches past the pin limit were cut.' })
  truncated: boolean;

  @ApiProperty({ type: [V2SearchPinDto] })
  pins: V2SearchPinDto[];
}

export class V2NeedTabDto {
  @ApiProperty({
    description:
      '`all_results` (the whole answer), `all_needs` (services that serve every picked area; only with two or more areas), or a need area code such as `N-LEG`.',
  })
  key: string;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Services in the tab (null: not counted). With `group_by=service` this counts services.',
  })
  count: number | null;

  @ApiProperty({
    type: [String],
    description:
      'The need areas the tab is about: empty on `all_results`, every picked area on `all_needs`, one area on an area tab.',
  })
  areas: string[];

  @ApiProperty({
    type: [String],
    description:
      'The `_id`s of the requested page of this tab, in order, followers after their leader. Each card is once in `results`, where its `id` is the same value.',
  })
  ids: string[];

  @ApiProperty({
    description:
      'The tab to open: the one whose services serve every picked need (`all_needs`, or the one area tab when only one area is picked), else `all_results`. `all_results` also opens while a likely need area is neither picked nor denied (`not_needed`, `passed_needs`, or a kind inside it).',
  })
  default: boolean;
}

export class V2SearchResponseDto extends OmitType(SearchResponseDto, [
  'search',
  'facets',
] as const) {
  @ApiProperty({ type: V2SearchBodyDto })
  search: {
    took: number;
    timed_out: boolean;
    _shards: ShardsInfo;
    hits: V2SearchHitsDto;
  };

  @ApiProperty({
    type: [V2FacetDto],
    description: 'Empty unless the tenant defines facets.',
  })
  facets: V2FacetDto[];

  @ApiProperty({
    enum: ['service', 'location'],
    description:
      'The unit of `search.hits`, `facets` and the need counts in `clarification`; `facets` and the need counts always count the unit, never the follower hits. `search.hits.total` counts the hits the pages show: with `service` that is the leaders and followers (only leaders when `followers_per_service=0`). When the answer is marked partial because followers could not be read, `hits.total` can be larger than the hits the pages show. `service`: one hit per service (request `group_by=service` and service grouping on). `location`: one hit per service location. A weak match returns `location`: it has no hits and its need counts count locations.',
  })
  grouped_by: 'service' | 'location';

  @ApiProperty({
    description:
      'True when the text found no good match (ISS-2796). Without `needs` there are no results, and `clarification` asks what the person needs; with `needs` the results are the services that carry those needs, ranked without the text.',
  })
  weak_match: boolean;
  @ApiProperty({
    required: false,
    enum: ['some', 'none'],
    description:
      'Sort relevance or distance with a search point. "none": no service in the kept (relevance-cut) results is within 25 miles (phone and online services do not count); show "We didn\'t find good matches nearby." Absent when near-first did not run (no point, an area search, another sort, a weak match, the switch off, or the distance read failed).',
  })
  nearby?: 'some' | 'none';
  @ApiPropertyOptional({
    description:
      'The text that was searched, when the typed text had a misspelled word. Search the typed text with `autocorrect=off`.',
  })
  corrected_query?: string;
  @ApiProperty({
    required: false,
    type: [V2PinDto],
    description:
      'Only with `include_pins=true`. One entry for every located location of the kept results, after the relevance cut and the filters and before paging: the page `hits` are among them. With `group_by=service` a service holds up to 11 locations. Up to 10000 entries. Absent when the pin read failed (the page is still valid; use `/v2/search/pins`). Empty for a weak match with no `needs`.',
  })
  pins?: V2PinDto[];
  @ApiPropertyOptional({
    type: [V2NeedTabDto],
    description:
      "Only with `tabs=need` and picked needs. `all_results` first, then `all_needs` (two or more picked areas), then one tab per picked area with at least one service. `results` holds every card of every tab page once: filter it by a tab's `ids`. A tab that could not be read is left out, the answer carries a `need_tabs_failed` notice (switch-day answer) and is not cached.",
  })
  need_tabs?: V2NeedTabDto[];
  @ApiPropertyOptional({
    enum: [true],
    description:
      'Set when one or more need tabs could not be read: they are left out of `need_tabs`, which never means they are empty. Absent when every tab was read.',
  })
  need_tabs_failed?: true;
  @ApiProperty({ type: V2IntentDto }) intent: V2IntentDto;
  @ApiProperty({ type: V2ClarificationDto }) clarification: V2ClarificationDto;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Null when classification was skipped or failed.',
  })
  model_version: string | null;
  @ApiProperty() rules_version: string;

  @ApiPropertyOptional({
    type: [V2SearchHitDto],
    description:
      'Page 1 of a crisis search only: up to 7 crisis lines ranked after the crisis pins, for a "Show more crisis lines" control. They are not pinned and also appear in the results at their own rank. Absent when there are no extra lines, after the crisis question is declined, and on every other search.',
  })
  crisis_more?: V2SearchHitDto[];

  @ApiPropertyOptional({
    type: V2LocationUsedDto,
    description: 'Where the search was placed.',
  })
  location_used?: V2LocationUsedDto;

  @ApiPropertyOptional({
    type: V2LocationNoteDto,
    description:
      'A place in the query that was not applied; the caller may offer it. Only when typed-town detection is on.',
  })
  location_note?: V2LocationNoteDto;
}
