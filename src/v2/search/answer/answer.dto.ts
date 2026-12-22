import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import {
  V2ClarificationDto,
  V2IntentTaxonomyDto,
  V2IntentUrgencyDto,
  V2LocationNoteDto,
  V2SearchResponseDto,
} from '../dto/v2-search-response.dto';

export class V2ResultDto {
  @ApiProperty() id: string;
  @ApiProperty({ description: 'Empty string when the service has no name.' })
  service_name: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  organization_name: string;
  @ApiProperty({ description: 'Empty string when unknown.' }) phone: string;
  @ApiProperty({ description: 'Empty string when unknown.' }) url: string;
  @ApiProperty({ description: 'Empty string when unknown.' }) email: string;
  @ApiProperty({ description: 'Empty string when unknown.' }) schedule: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  description: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  eligibility: string;
  @ApiProperty({ description: 'Empty string when unknown.' })
  application_process: string;
  @ApiProperty({
    description:
      'Street, city, state and postal code on one line. Empty string when the location has no address.',
  })
  address: string;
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
}

export class V2DebugDto {
  @ApiProperty({ description: 'Elasticsearch time in ms.' }) took: number;
  @ApiProperty() timed_out: boolean;
  @ApiProperty({ type: 'object', additionalProperties: true })
  _shards: Record<string, unknown>;
  @ApiProperty({ type: Number, nullable: true }) max_score: number | null;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  relevance_cutoff?: unknown;
  @ApiProperty({ type: [V2DebugHitDto] }) hits: V2DebugHitDto[];
}

export class V2AnswerClarificationDto extends OmitType(V2ClarificationDto, [
  'rules_version',
] as const) {}

export class V2UnderstoodNeedDto {
  @ApiProperty({ example: 'N-HOU-02', description: 'SUNE need code.' })
  code: string;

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
      'The spoken description of the need, same text as `description` on a question option. Absent when there is no text in the language of the request.',
  })
  description?: string;
}

export class V2UnderstoodDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The typed query when it is a string with text, else null.',
  })
  query: string | null;

  @ApiPropertyOptional({
    type: [V2IntentTaxonomyDto],
    description:
      'The `taxonomy` codes the request sent, as sent. Absent when none were sent.',
  })
  taxonomy?: V2IntentTaxonomyDto[];

  @ApiProperty({ type: [V2UnderstoodNeedDto] })
  needs: V2UnderstoodNeedDto[];

  @ApiProperty({
    type: V2IntentUrgencyDto,
    description: 'The urgency of the request. One value for the whole search.',
  })
  urgency: V2IntentUrgencyDto;
}

export const LOCATION_SOURCES = [
  'typed_in_query',
  'region',
  'coords',
  'none',
] as const;

export class V2LocationAreaDto {
  @ApiProperty({ enum: ['place', 'county', 'zip', 'state'] }) type: string;
  @ApiProperty({ example: 'place:5367000' }) id: string;
}

export class V2LocationDto {
  @ApiProperty({
    description:
      'The name of the place searched. Empty string when no place was found, and for sent `coords` (a point has no name).',
  })
  name: string;

  @ApiProperty({
    enum: LOCATION_SOURCES,
    description:
      '`typed_in_query`: a place typed in the query set the area, and it wins over a `region` or `coords` the request also sent. `region`: the request sent `region`; `name` is its first region and `areas` lists every region sent. `coords`: the request sent only `coords`. `none`: no place.',
  })
  source: (typeof LOCATION_SOURCES)[number];

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Latitude of the point searched: the sent `lat` (or `coords`), else the centre of the area. null when there is no point.',
  })
  lat: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Longitude of the point searched. null when there is no point.',
  })
  lng: number | null;

  @ApiProperty({
    type: [V2LocationAreaDto],
    description:
      'Every region the search used, in request order: one item for most requests, several for `region=a,b`. A place typed in the query gives one item. Empty with source `coords` or `none`.',
  })
  areas: V2LocationAreaDto[];

  @ApiPropertyOptional({
    type: V2LocationNoteDto,
    description:
      'A place in the query that was not applied; the caller may offer it. Only when typed-town detection is on.',
  })
  note?: V2LocationNoteDto;
}

export class V2SearchAnswerDto extends OmitType(V2SearchResponseDto, [
  'search',
  'clarification',
  'crisis_more',
  'weak_match',
  'nearby',
  'need_tabs_failed',
  'intent',
  'location_used',
  'location_note',
  'resolved_location',
] as const) {
  @ApiProperty({ type: V2UnderstoodDto }) understood: V2UnderstoodDto;

  @ApiProperty({ type: V2LocationDto }) location: V2LocationDto;

  @ApiProperty({
    description:
      'Services or locations the search found (see `grouped_by`). Can be larger than `results`: a page holds a part.',
  })
  total_items: number;

  @ApiProperty({ type: [V2ResultDto] }) results: V2ResultDto[];

  @ApiPropertyOptional({
    type: [V2ResultDto],
    description:
      'Page 1 of a crisis search only: up to 7 crisis lines ranked after the crisis pins, for a "Show more crisis lines" control. They are not pinned and also appear in `results` at their own rank. Absent when there are no extra lines, after the crisis question is declined, and on every other search.',
  })
  crisis_more?: V2ResultDto[];

  @ApiProperty({ type: V2AnswerClarificationDto })
  clarification: V2AnswerClarificationDto;

  @ApiPropertyOptional({
    type: [V2AnswerNoticeDto],
    description:
      'Things the caller should know about this answer, each with a `code` and a `text`. `partial_results`: part of the answer could not be read in time. `weak_match`: the text found no good match. `no_nearby_results`: no result is within 25 miles of the search point. `need_tabs_failed`: a need tab could not be read and is left out. `town_lookup_failed`: the typed place could not be looked up. `group_size_unknown`: the other locations of a service could not be read. `old_parameter`: the request used an old name; this notice is added per request and never cached. Absent when there is nothing to say.',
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
