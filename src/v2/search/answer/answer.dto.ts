import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import {
  V2HotlineDto,
  V2QuestionDto,
  V2SearchResponseDto,
  V2TaxonomyDto,
} from '../dto/v2-search-response.dto';
import {
  ANSWER_QUESTION_KINDS,
  AnswerQuestionKind,
  QUESTION_LEVELS,
  QuestionLevel,
} from './questions';

import {
  PLACE_RULES,
  type PlaceRule,
  type RankDistance,
  type RankHit,
  type RankListState,
} from '../../../search/internal/ranking/rank-trace';
export class V2ResultAddressDto {
  @ApiProperty({ description: 'Empty string when unknown.' })
  address_1: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  address_2: string;
  @ApiProperty({ description: 'Empty string when unknown.' }) city: string;
  @ApiProperty({ description: 'Empty string when unknown.' }) state: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  postal_code: string;
  @ApiProperty({ description: 'Empty string when unknown.' }) country: string;
  @ApiProperty({
    example: 'physical',
    description: 'Empty string when unknown.',
  })
  type: string;
}

export class V2ResultDto {
  @ApiProperty() id: string;
  @ApiProperty({
    description:
      'The name to show: the listing name, else the service record name (`service_own_name`). Empty string when the service has no name.',
  })
  service_name: string;
  @ApiProperty({
    description:
      'The name on the service record itself, which can differ from `service_name`. Empty string when unknown.',
  })
  service_own_name: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  organization_name: string;
  @ApiProperty({ description: 'Empty string when unknown.' }) phone: string;
  @ApiProperty({ description: 'Empty string when unknown.' }) url: string;
  @ApiProperty({ description: 'Empty string when unknown.' }) email: string;
  @ApiProperty({ description: 'Empty string when unknown.' }) schedule: string;
  @ApiProperty({
    description:
      'The text to show: the listing description, else `service_description`. Empty string when unknown.',
  })
  description: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  eligibility: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  application_process: string;
  @ApiProperty({ type: V2ResultAddressDto }) address: V2ResultAddressDto;
  @ApiProperty({ description: 'Empty string when unknown.' })
  summary: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  attribution: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  tenant_id: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  service_id: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  service_at_location_id: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  service_area_id: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  service_alert: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  service_alert_start_date: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  service_alternate_name: string;
  @ApiProperty({
    description:
      'The description on the service record itself, which can differ from `description`. Empty string when unknown.',
  })
  service_description: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  service_summary: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  location_name: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  location_alternate_name: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  location_description: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  location_summary: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  organization_id: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  organization_alternate_name: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  organization_description: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  organization_summary: string;
  @ApiProperty({ type: [V2TaxonomyDto] }) taxonomies: V2TaxonomyDto[];
  @ApiProperty({ type: 'object', additionalProperties: true })
  taxonomy_names: Record<string, unknown>;
  @ApiProperty({ type: 'object', additionalProperties: true })
  facets: Record<string, unknown>;
  @ApiProperty({ type: 'object', additionalProperties: true })
  attribute_values: Record<string, unknown>;
  @ApiProperty({ type: Number, nullable: true })
  priority: number | null;
  @ApiProperty({ type: Number, nullable: true })
  minimum_age: number | null;
  @ApiProperty({ type: Number, nullable: true })
  maximum_age: number | null;
  @ApiProperty() pinned: boolean;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Latitude. null when the location has no map point.',
  })
  lat: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Longitude. null when the location has no map point.',
  })
  lng: number | null;
  @ApiPropertyOptional({
    description:
      "Miles from the result's map point to the searched area's outline. Only on an area search.",
  })
  distance_miles?: number;
  @ApiPropertyOptional({
    type: [String],
    description:
      'Need codes sent in `needs` that this service matches, in sent order. Only when the request sent `needs`.',
  })
  matched_needs?: string[];
  @ApiPropertyOptional({
    description:
      'Opaque id, the same on every result of one service when `grouped_by` is `service`.',
  })
  group_key?: string;
  @ApiPropertyOptional({
    type: Boolean,
    description:
      'Always true when present: another location of the service of the leader before it.',
  })
  folded?: true;
  @ApiPropertyOptional({
    description:
      'Leaders only: locations of the group in this answer. Absent when the other locations could not be read.',
  })
  group_size?: number;
  @ApiPropertyOptional({
    description:
      'Leaders only: locations of the group that passed the follower rules, when the cap cut some.',
  })
  group_total?: number;
  @ApiPropertyOptional({
    type: Boolean,
    description: 'Always true when present: the result is a crisis pin.',
  })
  crisis_pin?: true;
}

export class V2CrisisMoreResultDto extends V2ResultDto {
  @ApiProperty({
    description:
      'True when `results` holds this service too, on this page or a later one. False: `total_items` does not count it.',
  })
  in_results: boolean;
}

export class V2AnswerNoticeDto {
  @ApiProperty({ example: 'partial_results' }) code: string;
  @ApiProperty() text: string;
  @ApiPropertyOptional({
    description: '`old_parameter` only: the request name that was sent.',
  })
  parameter?: string;
  @ApiPropertyOptional({
    type: [String],
    description:
      '`old_parameter` only: the new name or names. Empty when the old name is simply ignored.',
  })
  replaced_by?: string[];
  @ApiPropertyOptional({
    description:
      '`old_parameter` only: the last day the old name works. Absent while no date is set.',
  })
  until?: string;
  @ApiPropertyOptional({
    description:
      '`organization_named` only: the value to send as `organization_name`.',
  })
  organization_name?: string;
  @ApiPropertyOptional({
    description:
      '`organization_named` only: the words of the searched text (`corrected_query` when present) that name the organization.',
  })
  words?: string;
}

export class V2DebugHitDto {
  @ApiProperty() id: string;
  @ApiProperty() index: string;
  @ApiProperty({ type: Number, nullable: true }) score: number | null;
  @ApiProperty({
    type: 'array',
    nullable: true,
    items: { oneOf: [{ type: 'number' }, { type: 'string' }] },
  })
  sort: (number | string)[] | null;

  @ApiPropertyOptional({
    description:
      'Dev deployment only. Points of the service over all ranked lists.',
  })
  points?: number;

  @ApiPropertyOptional({ description: 'Dev only. Place by points alone.' })
  points_place?: number;

  @ApiPropertyOptional({
    enum: PLACE_RULES,
    description: 'Dev only. The rule that set the place of the result.',
  })
  placed_by?: PlaceRule;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description:
      'Dev only. Miles, and on a distance rule the relevance, loss and score.',
  })
  distance?: RankDistance;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description:
      'Dev only. Per ranked list: rank, of, weight, item_weight, points.',
  })
  lists?: RankHit['lists'];
}

export class V2DebugDto {
  @ApiProperty({ description: 'Elasticsearch time in ms.' }) took: number;
  @ApiProperty() timed_out: boolean;
  @ApiProperty({ type: 'object', additionalProperties: true })
  _shards: Record<string, unknown>;
  @ApiProperty({ type: Number, nullable: true }) max_score: number | null;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  relevance_cutoff?: unknown;
  @ApiPropertyOptional({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    description:
      'Dev only. The ranked lists that ran. A failed list gives no points.',
  })
  lists?: RankListState[];
  @ApiProperty({ type: [V2DebugHitDto] }) hits: V2DebugHitDto[];
  @ApiPropertyOptional({
    description:
      'Miles past the outline that were searched. Only on an area search.',
  })
  distance?: number;
  @ApiPropertyOptional({
    description: 'What the radius reached. Only on an area search.',
  })
  radius_match?: string;
  @ApiPropertyOptional({
    description: 'The `unlocated` applied. Only on an area search.',
  })
  unlocated?: string;
  @ApiProperty({
    type: [String],
    description:
      'The words of the query that named each place, in the order of `location.typed`.',
  })
  matched_text: string[];
  @ApiPropertyOptional({
    enum: ['weak_match', 'several_places'],
    description: 'Why a typed place is only offered.',
  })
  offer_reason?: 'weak_match' | 'several_places';
}

/** An open string in the schema, so a generated client accepts a new value. */
const knownValues = (values: readonly string[]): string =>
  ` Known values: ${values.map((value) => `\`${value}\``).join(', ')}.`;

export class V2QuestionAboutDto {
  @ApiProperty({ example: 'N-FOD', description: 'Need area (Tier 1) code.' })
  code: string;
  @ApiProperty({
    example: 'Food & Water',
    description: 'Name of the area in the `locale` of the request.',
  })
  name: string;
}

export class V2AnswerQuestionDto extends OmitType(V2QuestionDto, [
  'kind',
  'about',
  'type',
  'placement',
] as const) {
  @ApiProperty({
    type: String,
    description:
      'What the question asks: `emergency` (is the person in danger, and how soon do they need help), `urgency` (how soon), `narrow` (which kind of help: inside the area in `about`, or which need area when `about` is null), `broaden` (more kinds inside the area in `about`, or every need area when `about` is null). `kind` can get new values: a client that does not know one shows the question from `stem`, the option labels and `parameter=value`, or shows the results; it never skips a question with `hotlines`.' +
      knownValues(ANSWER_QUESTION_KINDS),
  })
  kind: AnswerQuestionKind;
  @ApiProperty({
    type: V2QuestionAboutDto,
    nullable: true,
    description:
      'The one need area the question is about; null when it is about no single area.',
  })
  about: V2QuestionAboutDto | null;
  @ApiProperty({
    type: 'integer',
    enum: QUESTION_LEVELS,
    description:
      'Where the question goes, whatever its `kind`. 1: over everything (a strong danger sign). 2: before the results, worth an answer first. 3: beside the results, which never wait for it. A question with `hotlines` is always first and never skipped, also at level 3.',
  })
  level: QuestionLevel;
}

export const V2_PLACE_TYPES = [
  'place',
  'county',
  'zip',
  'state',
  'address',
  '',
] as const;

export class V2PlaceDto {
  @ApiProperty({
    example: 'Seattle, WA',
    description:
      'The state is in the name. Empty string for sent `coords` and for a region that could not be read.',
  })
  name: string;

  @ApiProperty({
    example: 'place:5363000',
    description:
      'Region id. Empty string for sent `coords` and for a typed street address.',
  })
  id: string;

  @ApiProperty({ enum: V2_PLACE_TYPES })
  type: (typeof V2_PLACE_TYPES)[number];

  @ApiProperty({ type: Number, nullable: true }) lat: number | null;
  @ApiProperty({ type: Number, nullable: true }) lng: number | null;

  @ApiProperty({ description: 'Whether the search ran in this place.' })
  used: boolean;
}

export class V2AnswerLocationDto {
  @ApiProperty({
    type: [V2PlaceDto],
    description:
      'Places named in the query, or the town a misspelled word most likely means (`used` is false). A street address or a street name is a place of type `address`: when it is used, the search runs around its point (`address_distance`). An address that is not sure is listed with `used: false` beside the town the search uses; pick it by sending its `lat` and `lng`. When one is used, the search ran there and `selected` is the fallback (resend it with `town=off`).',
  })
  typed: V2PlaceDto[];

  @ApiProperty({
    type: [V2PlaceDto],
    description:
      'The `region` ids the request sent, in order, else its `coords`. When nothing in either list is used, there is no place limit, except the `geometry` of a POST body.',
  })
  selected: V2PlaceDto[];
}

export class V2SearchAnswerDto extends OmitType(V2SearchResponseDto, [
  'search',
  'clarification',
  'crisis_more',
  'weak_match',
  'nearby',
  'need_tabs_failed',
  'location_used',
  'location_note',
  'resolved_location',
  'relevance_cutoff',
  'list',
] as const) {
  @ApiPropertyOptional({
    enum: ['on', 'loose'],
    description:
      'The list this answer holds, when relevance decided it: `on` is Best, `loose` is All (request `relevance_cutoff`). With it, the total, `limit` and `facets` count services: a page holds `limit` services, each with its follower hits, and the last page is the total divided by `limit`, rounded up. Absent: relevance did not make this answer Best or All. That is a tenant without the setting, no query text, no results, picked needs with a text that found no good match, or marks that could not be read in time. A client can still offer both lists: `relevance_cutoff` is valid on every request, and the two can then hold the same services.',
  })
  relevance_cutoff?: 'on' | 'loose';

  @ApiProperty({ type: V2AnswerLocationDto }) location: V2AnswerLocationDto;

  @ApiProperty({
    description:
      'Services or locations the search found (see `grouped_by`). Can be larger than `results`: a page holds a part.',
  })
  total_items: number;

  @ApiProperty({ type: [V2ResultDto] }) results: V2ResultDto[];

  @ApiPropertyOptional({
    type: [V2CrisisMoreResultDto],
    description:
      'Page 1 of a crisis search only: up to 7 crisis lines ranked after the crisis pins, for a "Show more crisis lines" control. They are not pinned. A service can stand in `results` too: `in_results` says so. The services of the whole answer are `total_items` plus the lines with `in_results: false`. Absent when there are no extra lines, after the crisis question is declined, and on every other search.',
  })
  crisis_more?: V2CrisisMoreResultDto[];

  @ApiProperty({
    type: [V2AnswerQuestionDto],
    description:
      'The questions to ask, in the order to show them; an empty list when there is none. A client can show any question without knowing its `kind`: show `stem` and the option labels, and send `parameter=value` for each pick. When a question has `hotlines`, also show its numbers. At most 1 question per answer has level 2; level 3 has no cap. The API keeps no count across answers: a client sets its own limit on the questions one person gets. With `clarify=step` the list has at most one question.',
  })
  questions: V2AnswerQuestionDto[];

  @ApiPropertyOptional({
    type: V2HotlineDto,
    description:
      'A number to call. Set when the search has no results, and with the `may_not_match` notice.',
  })
  phone_line?: V2HotlineDto;

  @ApiPropertyOptional({
    type: [V2AnswerNoticeDto],
    description:
      'Things the caller should know about this answer, each with a `code` and a `text`. `partial_results`: part of the answer could not be read in time. `weak_match`: the text found no good match. `no_nearby_results`: no result is within 25 miles of the search point. `need_tabs_failed`: a need tab could not be read and is left out. `town_lookup_failed`: the typed place could not be looked up. `corrected_query`: a misspelled word was put right (the `corrected_query` field holds the searched text). `group_size_unknown`: the other locations of a service could not be read. `may_not_match`: the text has no clear need and the results do not hold its words; its `text` is in the `locale` of the request and can be shown to the person. `organization_named`: the text names an organization; send `organization_name` to list only its services, and `words` holds the part of the text that names it. `old_parameter`: the request used an old name; this notice is added per request and never cached. Absent when there is nothing to say.',
  })
  notices?: V2AnswerNoticeDto[];

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'string' },
    example: { 'N-HOU': 'Housing', 'N-HOU-02': 'Keeping My Home' },
    description:
      'Need code to name, in the `locale` of the request, for every need code in this answer (`matched_needs`, `intent.needs`, question option values, `need_tabs`, `pins`). Absent when the answer holds no need code. `GET /v2/needs` lists all of them.',
  })
  need_names?: Record<string, string>;

  @ApiPropertyOptional({
    type: V2DebugDto,
    description:
      'Search engine internals. Only when the request sends `debug=true`.',
  })
  debug?: V2DebugDto;
}

export class V2NeedDto {
  @ApiProperty({ example: 'N-HOU-02' }) code: string;
  @ApiProperty({ example: 'Keeping My Home' }) name: string;
  @ApiPropertyOptional({
    description:
      'The spoken description. Absent when there is none in the language of the request (English only today).',
  })
  description?: string;
}

export class V2NeedAreaDto extends V2NeedDto {
  @ApiProperty({ type: [V2NeedDto] }) needs: V2NeedDto[];
}

export class V2NeedCatalogDto {
  @ApiProperty({
    type: [V2NeedAreaDto],
    description: 'The 16 need areas, each with its needs.',
  })
  needs: V2NeedAreaDto[];
}
