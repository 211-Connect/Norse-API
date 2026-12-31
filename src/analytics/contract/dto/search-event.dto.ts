import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  Equals,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  FILTER_MAX_LENGTH,
  FILTERS_MAX,
  NEEDS_MAX,
  BOT_VERDICTS,
  BotVerdict,
  HOST_MAX_LENGTH,
  ID_MAX_LENGTH,
  NORSE_SURFACES,
  QUERY_LABEL_MAX_LENGTH,
  REFINEMENT_TYPES,
  SEARCH_SORTS,
  SearchSort,
  RefinementType,
  SEARCH_API_VERSIONS,
  SEARCH_LIMIT_MAX,
  SearchApiVersion,
  UTM_SOURCE_MAX_LENGTH,
} from '../analytics-event.constants';
import { MAX_QUERY_LENGTH } from '../../../search/internal/query-log';
import { AnalyticsEventPayloadDto } from './analytics-event-payload.dto';
import {
  CacheHitsDto,
  NeedStateDto,
  SearchPlaceDto,
  SearchRequestDto,
  UrgencyStateDto,
  UserPlaceDto,
} from './search-parts.dto';

/**
 * Fields both kinds of `search` event carry. Not validated on its own: a search
 * is a SearchFromApiEventDto or a SearchFromCacheEventDto, told apart by `servedFrom`.
 */
export abstract class SearchEventDto extends AnalyticsEventPayloadDto {
  @ApiProperty({ enum: ['search'] })
  @Equals('search')
  event: 'search';

  @ApiProperty({
    format: 'uuid',
    description:
      'This showing of results. Norse-API: equals requestId. Norse cache hit: a new id Norse made.',
  })
  @IsUUID('7')
  searchId: string;

  @ApiPropertyOptional({
    format: 'uuid',
    type: String,
    nullable: true,
    description:
      'The searchId this search follows (refinement or next page), from x-parent-request-id.',
  })
  @IsOptional()
  @IsUUID('7')
  parentRequestId?: string | null;

  @ApiPropertyOptional({
    enum: REFINEMENT_TYPES,
    nullable: true,
    description:
      "Why this search follows parentRequestId (x-refinement-type, from Norse's nav-from cookie). Closed: a new type is added to the database, then here, then in Norse.",
  })
  @IsOptional()
  @IsIn(REFINEMENT_TYPES)
  refinementType?: RefinementType | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: ID_MAX_LENGTH,
    description: 'Widget id when surface is widget.',
  })
  @IsOptional()
  @IsString()
  @Length(1, ID_MAX_LENGTH)
  widgetId?: string | null;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description: "Tenant's Umami website id (x-website-id).",
  })
  @IsOptional()
  @IsUUID()
  websiteId?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: UTM_SOURCE_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @Length(1, UTM_SOURCE_MAX_LENGTH)
  utmSource?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: HOST_MAX_LENGTH,
    description: 'Host of the referring site, never a full URL.',
  })
  @IsOptional()
  @IsString()
  @Length(1, HOST_MAX_LENGTH)
  referrerHost?: string | null;

  @ApiPropertyOptional({
    enum: BOT_VERDICTS,
    nullable: true,
    description:
      "Norse's Arcjet verdict from x-bot-verdict; null for partners and when Norse had no decision. Closed: a new verdict is added here and in Norse together.",
  })
  @IsOptional()
  @IsIn(BOT_VERDICTS)
  botVerdict?: BotVerdict | null;

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  page: number;

  @ApiProperty({
    minimum: 1,
    maximum: SEARCH_LIMIT_MAX,
    description: 'Results asked for: 25-300 on v1, 1-300 on v2.',
  })
  @IsInt()
  @Min(1)
  @Max(SEARCH_LIMIT_MAX)
  limit: number;

  @ApiPropertyOptional({
    type: UserPlaceDto,
    nullable: true,
    description:
      'Where the person is, at zip and county level only, never coordinates: Norse-API reverse-geocodes x-user-coords (the browser location the visitor shared, rounded to about 1 km). null when unknown.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => UserPlaceDto)
  userPlace?: UserPlaceDto | null;
}

/**
 * What a search asked for and what it returned: the fields every search row
 * carries, whether Norse-API answered it or Norse served it from its cache.
 * Not validated on its own.
 */
export abstract class SearchResultsEventDto extends SearchEventDto {
  @ApiProperty({
    enum: SEARCH_API_VERSIONS,
    description:
      'The API version that produced the results; on a Norse cache hit, that of the cached search (no call was made).',
  })
  @IsIn(SEARCH_API_VERSIONS)
  apiVersion: SearchApiVersion;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Search engine that answered, e.g. v2 or classic. Open string.',
  })
  @IsOptional()
  @IsString()
  engine?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  modelVersion?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  rulesVersion?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'e.g. text. Open string.',
  })
  @IsOptional()
  @IsString()
  queryType?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: MAX_QUERY_LENGTH,
    description:
      'The query text; null when the search had no text (v2 intent.query semantics) or the text was not kept. At most MAX_QUERY_LENGTH, as the search request itself.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_QUERY_LENGTH)
  query?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: QUERY_LABEL_MAX_LENGTH,
    description:
      'v1 taxonomy searches: the name the visitor saw for the code in `query` (`query_label` of GET /search), e.g. Food Pantries. For display only: it depends on the language and the page. null on every other search.',
  })
  @IsOptional()
  @IsString()
  @Length(1, QUERY_LABEL_MAX_LENGTH)
  queryLabel?: string | null;

  @ApiProperty({
    minLength: 1,
    description:
      'Language of the search: primary subtag of accept-language / the locale parameter (es-MX -> es), the value that picks the Elasticsearch index.',
  })
  @IsString()
  @MinLength(1)
  locale: string;

  @ApiPropertyOptional({
    type: Boolean,
    nullable: true,
    description:
      'v2: true outside the full-v2 languages (isFullV2Locale). null on v1.',
  })
  @IsOptional()
  @IsBoolean()
  limitedLocale?: boolean | null;

  @ApiPropertyOptional({
    type: SearchRequestDto,
    nullable: true,
    description:
      'v2 needs, passed_needs and urgency as the engine read them (passed_needs = not_needed and passed_needs; crisis=yes is urgency U-0); null on v1.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => SearchRequestDto)
  request?: SearchRequestDto | null;

  @ApiProperty({
    type: [NeedStateDto],
    description: 'Needs v2 returned (use and ask only), in order; empty on v1.',
  })
  @IsArray()
  @ArrayMaxSize(NEEDS_MAX)
  @ValidateNested({ each: true })
  @Type(() => NeedStateDto)
  needs: NeedStateDto[];

  @ApiPropertyOptional({
    type: UrgencyStateDto,
    nullable: true,
    description: 'The urgency v2 returned; null on v1.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => UrgencyStateDto)
  urgency?: UrgencyStateDto | null;

  @ApiProperty({
    type: [String],
    description:
      'Questions v2 returned, ranked, each as `kind:about:level` (`narrow:N-FOD:2`; `about` is empty when the question is about no single area: `urgency::3`). Older events hold the question type alone (emergency, urgency, need, confirm_urgency, find_need, narrow). Open strings. Empty on v1.',
  })
  @IsArray()
  @IsString({ each: true })
  @MinLength(1, { each: true })
  questions: string[];

  @ApiPropertyOptional({
    type: SearchPlaceDto,
    nullable: true,
    description: 'Where help is wanted; null when the search had no place.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => SearchPlaceDto)
  place?: SearchPlaceDto | null;

  @ApiPropertyOptional({
    type: [String],
    nullable: true,
    maxItems: FILTERS_MAX,
    description:
      'Result-panel filters (facets) as `key:value`, one entry per value, sorted. Empty when the search had none; null when not recorded (v2 for now).',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(FILTERS_MAX)
  @IsString({ each: true })
  @MaxLength(FILTER_MAX_LENGTH, { each: true })
  filters?: string[] | null;

  @ApiPropertyOptional({
    enum: SEARCH_SORTS,
    nullable: true,
    description:
      'v1: the order the search was asked for (`sort` of GET /search, relevance when the request had none), chosen by the visitor or the default. null when not recorded (v2).',
  })
  @IsOptional()
  @IsIn(SEARCH_SORTS)
  sort?: SearchSort | null;

  @ApiProperty({ minimum: 0, description: 'Results the search returned.' })
  @IsInt()
  @Min(0)
  resultCount: number;

  @ApiPropertyOptional({
    type: Boolean,
    nullable: true,
    description: 'null means not measured (v1), never false.',
  })
  @IsOptional()
  @IsBoolean()
  weakMatch?: boolean | null;

  @ApiProperty({
    type: [String],
    description:
      'serviceAtLocationId of every returned result, in order: the rank is the position (1-based).',
  })
  @IsArray()
  @IsString({ each: true })
  @Length(1, ID_MAX_LENGTH, { each: true })
  results: string[];
}

/**
 * A search Norse-API answered (v1 and v2, every caller). Keeps the request and
 * what v2 returned, raw: statuses such as offered or confirmed are worked out in reports.
 */
export class SearchFromApiEventDto extends SearchResultsEventDto {
  @ApiProperty({ enum: ['norse_api'] })
  @Equals('norse_api')
  servedFrom: 'norse_api';

  @ApiProperty({
    format: 'uuid',
    description: 'Norse-API request id (x-request-id).',
  })
  @IsUUID('7')
  requestId: string;

  @ApiPropertyOptional({
    type: CacheHitsDto,
    nullable: true,
    description: 'Norse-API internal caches that answered.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => CacheHitsDto)
  cacheHits?: CacheHitsDto | null;

  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  latencyMs?: number | null;
}

/**
 * A search Norse answered from its Redis cache, or by joining another
 * visitor's identical search in flight; no call of its own reached Norse-API.
 * Carries the same search fields as a norse_api row (Norse fills them at the
 * cache hit, Norse-API resolves only `place` at ingest, see
 * SearchCacheHitInputDto), so reports read one table without a join.
 * `requestId`, `cacheHits` and `latencyMs` are about a Norse-API call and are
 * rejected as unknown fields.
 */
export class SearchFromCacheEventDto extends SearchResultsEventDto {
  // Adds to the parent's check: only Norse serves from its cache.
  @ApiProperty({ enum: NORSE_SURFACES })
  @IsIn(NORSE_SURFACES)
  surface: (typeof NORSE_SURFACES)[number];

  @ApiProperty({ enum: ['norse_cache'] })
  @Equals('norse_cache')
  servedFrom: 'norse_cache';

  @ApiProperty({
    format: 'uuid',
    description:
      "searchId of the Norse-API search whose results were cached, possibly another visitor's.",
  })
  @IsUUID('7')
  resultsFromSearchId: string;
}
