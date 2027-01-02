import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsDefined,
  IsInt,
  IsIn,
  Max,
  Min,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Validate,
  ValidateIf,
  ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import {
  IsQueryWithinMaxLengthConstraint,
  SearchResourcesQueryDto,
} from '../../../search/dto/search-query.dto';
import { ValidatedByRoutePipe } from '../../../common/pipes/global-validation.pipe';
import { RELEVANCE_CUTOFF_VALUES } from '../../../search/internal/relevance-cutoff/types';
import { MAX_QUERY_LENGTH } from '../../../search/internal/query-log';
import { NX, isKnownCode, isTier1, isTier2 } from '../../rules/sune';
import { URGENCY } from 'src/common/urgency-codes';

export const V2_URGENCY_CODES = Object.values(URGENCY);
export const V2_CRISIS_VALUES = ['yes', 'no', 'unanswered'] as const;

export const V2_CLARIFY_VALUES = ['auto', 'step', 'never'] as const;
export const V2_TOWN_VALUES = ['auto', 'off'] as const;
export const V2_AUTOCORRECT_VALUES = ['auto', 'off'] as const;
const MAX_ORGANIZATION_NAME_LENGTH = 200;

const toCount = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? Number.NaN : Number(value);

export const V2_TABS_VALUES = ['need'] as const;
export const V2_INCLUDE_PINS_VALUES = ['true', 'false'] as const;
export const V2_DEBUG_VALUES = ['true', 'false'] as const;
export const V2_GROUP_BY_VALUES = ['location', 'service'] as const;

/** Codes that are neither SUNE Tier 1, Tier 2 nor N-X, in request order. */
function unknownCodes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (v): v is string => typeof v === 'string' && !isKnownCode(v),
  );
}

function withUpperCaseHint(code: string): string {
  const upper = code.toUpperCase();
  return upper !== code && isKnownCode(upper)
    ? `${code} (codes are upper case: ${upper})`
    : code;
}

@ValidatorConstraint({ name: 'isSelectableNeedCode', async: false })
class IsSelectableNeedCodeConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return (
      Array.isArray(value) &&
      value.every((v) => typeof v === 'string' && (isTier1(v) || isTier2(v)))
    );
  }
  defaultMessage(args: ValidationArguments): string {
    const unknown = unknownCodes(args.value);
    const parts = [
      ...(unknown.length > 0
        ? [`unknown need code(s): ${unknown.map(withUpperCaseHint).join(', ')}`]
        : []),
      ...(Array.isArray(args.value) && args.value.includes(NX)
        ? ['N-X ("need not yet known") is internal and not accepted']
        : []),
    ];
    return [
      '$property must hold only SUNE Tier 1 or Tier 2 need codes',
      ...parts,
    ].join('; ');
  }
}

const MARK_LISTS = ['needs', 'not_needed', 'unanswered'] as const;

/** A need code carries one mark; the later list is the one at fault. */
@ValidatorConstraint({ name: 'needsHaveOneMark', async: false })
class NeedsHaveOneMarkConstraint implements ValidatorConstraintInterface {
  private overlap(args: ValidationArguments): string | undefined {
    const o = args.object as Record<string, unknown>;
    const codes = (key: string): string[] => {
      const v = o[key];
      return Array.isArray(v) ? (v as string[]) : [];
    };
    const own = new Set(codes(args.property));
    for (const name of MARK_LISTS) {
      if (name === args.property) break;
      const code = codes(name).find((c) => own.has(c));
      if (code) {
        return `${code} is in ${name} and ${args.property}; send each need code in one list`;
      }
    }
    return undefined;
  }
  validate(_value: unknown, args: ValidationArguments): boolean {
    return this.overlap(args) === undefined;
  }
  defaultMessage(args: ValidationArguments): string {
    return this.overlap(args) ?? 'a need code is in two lists';
  }
}

/**
 * `needs=A&needs=B` and `needs=A,B` (and a mix) become one ordered, de-duplicated
 * array. Non-string input is left as is, so the validators reject it.
 */
export function toCodeList(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  const raw = Array.isArray(value) ? value : [value];
  if (!raw.every((v) => typeof v === 'string')) return value;
  const codes = (raw as string[])
    .flatMap((v) => v.split(','))
    .map((v) => v.trim())
    .filter(Boolean);
  return Array.from(new Set(codes));
}

export const V2_RELEVANCE_CUTOFF_VALUES = [
  ...RELEVANCE_CUTOFF_VALUES,
  'loose',
] as const;
export type V2RelevanceCutoffValue =
  (typeof V2_RELEVANCE_CUTOFF_VALUES)[number];

/**
 * Query of `GET /v2/search`: the v1 search parameters (location, paging, sort,
 * cutoff, filters) minus `query_type` (v2 always runs hybrid), plus the v2-only
 * fields. Draft until the v2 ADR (ISS-2493).
 */
@ValidatedByRoutePipe()
export class V2SearchQueryDto extends OmitType(SearchResourcesQueryDto, [
  'query_type',
  'query_label',
  'query',
  'coords',
  'relevance_cutoff',
  'page',
] as const) {
  @ApiPropertyOptional({
    minimum: 1,
    default: 1,
    description:
      'Page number. No upper limit: every result is reachable, past 10,000 rows too. A page past the end has no hits.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({
    type: Number,
    minimum: -90,
    maximum: 90,
    description:
      'Latitude of the search point, -90 to 90. Send with `lng`; one without the other is a 400. Replaces `coords`.',
    example: 47.751076,
  })
  @ValidateIf(
    (o: V2SearchQueryDto) => o.lat !== undefined || o.lng !== undefined,
  )
  @Type(() => Number)
  @IsDefined({ message: 'lat and lng are sent together; lat is missing' })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-90)
  @Max(90)
  lat?: number;

  @ApiPropertyOptional({
    type: Number,
    minimum: -180,
    maximum: 180,
    description:
      'Longitude of the search point, -180 to 180. Send with `lat`; one without the other is a 400. Replaces `coords`.',
    example: -120.740135,
  })
  @ValidateIf(
    (o: V2SearchQueryDto) => o.lat !== undefined || o.lng !== undefined,
  )
  @Type(() => Number)
  @IsDefined({ message: 'lat and lng are sent together; lng is missing' })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-180)
  @Max(180)
  lng?: number;

  /** The point as `[longitude, latitude]`, the shape the search reads. Set from `lat` and `lng` by `withCoords`. */
  coords?: [number, number];

  // v1 keeps @Min(25); v2 takes 1 to 300 (Lucas 2026-11-17).
  @ApiPropertyOptional({
    minimum: 1,
    maximum: 300,
    default: 25,
    description:
      'Hits per page. In the lists Best and All (the answer has `relevance_cutoff`) with `group_by=service`, `limit` and the total count services, and each service brings its follower hits on top. In every other answer with `group_by=service`, `limit` counts every hit in the page, leaders and followers together. A group never splits across pages, so the last page can hold fewer, and `hits.total` counts every hit the pages show, so the number of pages is `ceil(hits.total / limit)` and the last page is never empty. With `followers_per_service=0`, `limit` and `hits.total` count services.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(300)
  limit: number = 25;

  @ApiPropertyOptional({
    enum: V2_RELEVANCE_CUTOFF_VALUES,
    description:
      'Trims low-relevance results. Absent: `on`, unless the tenant setting `cutoff_window` is `off`, then `off`. `off` does not trim: it returns every match of the plain search, which for a text can be fewer services than `on`. `on` trims when there is query text. Empty query: always off. `on` is the list Best: the services that match well, up to 500. `loose` is the list All: every relevant service, Best first in the same order, then the rest. The answer names the list in `relevance_cutoff`.',
  })
  @IsOptional()
  @IsIn(V2_RELEVANCE_CUTOFF_VALUES)
  relevance_cutoff?: V2RelevanceCutoffValue;

  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_ORGANIZATION_NAME_LENGTH,
    description:
      'Keeps only services whose organization name or alternate name has these words together and in order. Case, accents, punctuation, "&" or "and" (with or without spaces), periods in initials ("Y.W.C.A." or "YWCA"), "St" or "Saint", a leading "The", possessive endings and (in English) word endings such as plurals do not matter. Composes with `organization_id`, the place and the filters.',
    example: 'Salvation Army',
  })
  @IsOptional()
  @IsString()
  @Matches(/\S/, { message: 'organization_name must not be empty' })
  @MaxLength(MAX_ORGANIZATION_NAME_LENGTH)
  organization_name?: string;

  // v1 also takes a string array or an AND/OR object. v2 has no use for them:
  // they reached the search as "food,rent" or "[object Object]" (break run
  // 2026-11-14). ADR 0039 OpenAPI draft types query as a string.
  @ApiPropertyOptional({
    type: String,
    default: '',
    maxLength: MAX_QUERY_LENGTH,
    description:
      'Free text. A repeated parameter or an AND/OR object is a 400.',
  })
  @IsOptional()
  @IsString({
    message: 'query must be a string (one query parameter, plain text)',
  })
  // The v1 rule, one place (David, PR #278 and #279 reviews): 500 UTF-16
  // units, as Elasticsearch counts (an emoji is 2); Elasticsearch rejects a
  // prefix query over 1000 characters, and a cap keeps a pasted transcript out
  // of the logs and the embedding call. Classify still cuts to 512.
  @Validate(IsQueryWithinMaxLengthConstraint)
  query: string = '';

  @ApiPropertyOptional({
    type: [String],
    description:
      'Confirmed need codes. Repeat the parameter (`needs=A&needs=B`) or send a ' +
      'comma-separated list (`needs=A,B`). They never filter. In a relevance order, a sent need counts more than a model guess in the ranking. Name and distance sorts do not use them for order.',
    example: ['N-HOU-02'],
  })
  @IsOptional()
  @Transform(({ value }) => toCodeList(value))
  @IsArray()
  @Validate(IsSelectableNeedCodeConstraint)
  needs?: string[];

  @ApiPropertyOptional({
    type: [String],
    description:
      'Need codes the person said they do not need. They get no boost and are never offered in a question. ' +
      'Same formats and codes as `needs`: an unknown code or N-X is a 400 that names it. A code sent in two of `needs`, `not_needed` and `unanswered` is a 400 that names it.',
  })
  @IsOptional()
  @Transform(({ value }) => toCodeList(value))
  @IsArray()
  @Validate(IsSelectableNeedCodeConstraint)
  @Validate(NeedsHaveOneMarkConstraint)
  not_needed?: string[];

  @ApiPropertyOptional({
    type: [String],
    description:
      'Need codes the person passed over (skipped). A model guess for one of them keeps its boost. A question whose options all carry a mark (`needs`, `not_needed` or `unanswered`) is not sent.',
  })
  @IsOptional()
  @Transform(({ value }) => toCodeList(value))
  @IsArray()
  @Validate(IsSelectableNeedCodeConstraint)
  @Validate(NeedsHaveOneMarkConstraint)
  unanswered?: string[];

  @ApiPropertyOptional({
    enum: V2_URGENCY_CODES,
    description:
      'Urgency the caller confirmed. `U-X` means the person skipped the question: no urgency is used and the question is not sent again. With `clarify=step` it also skips the danger question and its hotlines, so do not carry it over to a new `query`. `U-1` to `U-4` hide the emergency card, also on a keyword floor hit. `U-0` is the old form of `crisis=yes`.',
  })
  @IsOptional()
  @IsIn(V2_URGENCY_CODES)
  urgency?: (typeof V2_URGENCY_CODES)[number];

  @ApiPropertyOptional({
    enum: V2_CRISIS_VALUES,
    description:
      '`yes`: danger, the hotline card (same as `urgency=U-0`, and it wins over another urgency). `no`: the person is not in a crisis; the crisis pins and the danger question are dropped; the urgency question comes next, except with `clarify=step`, where this answer ends the urgency step. `declined` is accepted as the old name of `no`. `unanswered`: the person skipped the danger question; the pins stay and the question is not sent again. An explicit `urgency=U-0` still pins.',
  })
  @IsOptional()
  @IsIn(V2_CRISIS_VALUES)
  crisis?: (typeof V2_CRISIS_VALUES)[number];

  @ApiPropertyOptional({
    enum: V2_CLARIFY_VALUES,
    default: 'auto',
    description:
      '`auto` returns every clarification question. `step` returns at most one, the next to ask: how soon (the safety question with `hotlines` takes its place on a danger sign), then which area, then which kind of help; no question means show the results. An `urgency` (also `U-X`) or a `crisis` answer ends the first step. `never` keeps only the emergency question.',
  })
  @IsOptional()
  @IsIn(V2_CLARIFY_VALUES)
  clarify: (typeof V2_CLARIFY_VALUES)[number] = 'auto';

  @ApiPropertyOptional({
    enum: V2_TOWN_VALUES,
    default: 'auto',
    description:
      '`auto` lets a place typed in the query set the search area. `off` ignores a place typed in the query.',
  })
  @IsOptional()
  @IsIn(V2_TOWN_VALUES)
  town?: (typeof V2_TOWN_VALUES)[number];

  @ApiPropertyOptional({
    minimum: 0,
    type: Number,
    description:
      'Miles around a street address typed in the query, when the search uses it (`location.typed` with type `address`). `0`: no limit. Absent: 10. `distance` belongs to the place the request sends and is not used for a typed address.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  address_distance?: number;

  @ApiPropertyOptional({
    enum: V2_AUTOCORRECT_VALUES,
    default: 'auto',
    description:
      '`off` searches the words as typed. `auto` may put a rare word right (`corrected_query` in the response).',
  })
  @IsOptional()
  @IsIn(V2_AUTOCORRECT_VALUES)
  autocorrect?: (typeof V2_AUTOCORRECT_VALUES)[number];

  @ApiPropertyOptional({
    enum: V2_GROUP_BY_VALUES,
    default: 'service',
    description:
      '`service` returns one leader hit per service, the nearest copy first, with some of its other locations as follower hits right after it (`folded: true`). In the lists Best and All a page holds `limit` leaders and their followers. In every other answer a quarter of the page (rounded up) is leaders, and followers fill the rest, dealt evenly across the services on the page in rank order, at most 3 per service for a coordinates search and 10 for a `region` search. `location` returns a flat list of service locations. The server folds only when service folding is switched on; `grouped_by` in the response says which unit came back.',
  })
  @IsOptional()
  @IsIn(V2_GROUP_BY_VALUES)
  group_by: (typeof V2_GROUP_BY_VALUES)[number] = 'service';

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 10,
    type: Number,
    description:
      'Folded responses only (`grouped_by` is `service`). Follower hits per service, capped by the search mode: 3 with `coords`, 10 with `region`. Absent: the mode cap. A value above the mode cap is accepted and capped (7 with `coords` gives 3). In the lists Best and All `hits.total` counts services. In every other answer it counts the leaders and followers the pages deal, so the number of pages is `ceil(hits.total / limit)`. `0`: one hit per service. `limit` and `hits.total` both count services, so the number of pages is `ceil(hits.total / limit)`. Every hit is a leader and no hit is `folded`. `group_total` says how many other locations passed the follower rules; those locations are not in the response. Use `0` to answer "which service" first and "which location" second. The leader is the nearest location only when `coords` is sent; without `coords` it is the location with the best match. To list the other locations of a service, call again with a higher value, with `group_by=location`, or use `/v2/search/pins`. Ignored with `group_by=location` and by `/v2/search/pins`. A value outside 0 to 10 is a 400. A blank value counts as absent.',
  })
  @IsOptional()
  @Transform(({ value }) => toCount(value))
  @IsInt()
  @Min(0)
  @Max(10)
  followers_per_service?: number;

  @ApiPropertyOptional({
    enum: V2_INCLUDE_PINS_VALUES,
    default: 'false',
    description:
      'With `true`, the response holds `pins`: one compact entry for every located location of the kept results, after the relevance cut and the filters and before paging, so a map can draw the whole result set from this one response. The pins come from the same request as the page, so the two share one membership. With `group_by=service` a service holds up to 11 locations. Same search, so `/v2/search/pins` is not needed. Absent or `false`: no `pins` and no extra read. A value other than `true` or `false` is a 400. Ignored by `/v2/search/pins`, which always returns pins.',
  })
  @IsOptional()
  @IsIn(V2_INCLUDE_PINS_VALUES)
  include_pins?: (typeof V2_INCLUDE_PINS_VALUES)[number];

  @ApiPropertyOptional({
    enum: V2_DEBUG_VALUES,
    default: 'false',
    description:
      'With `true`, the answer holds a `debug` block with search engine internals (time, shards, relevance cut, per-result scores). Absent or `false`: no `debug`. It does not change the search or the cached answer.',
  })
  @IsOptional()
  @IsIn(V2_DEBUG_VALUES)
  debug?: (typeof V2_DEBUG_VALUES)[number];

  @ApiPropertyOptional({
    enum: V2_TABS_VALUES,
    description:
      "With `need`, the response holds `need_tabs`: one list per picked need area, plus one for services that serve every picked area when two or more areas are picked. Each tab runs the same search with only that area's need list. Absent: no `need_tabs` and no extra reads. Any other value is a 400.",
  })
  @IsOptional()
  @IsIn(V2_TABS_VALUES)
  tabs?: (typeof V2_TABS_VALUES)[number];

  @ApiPropertyOptional({
    example: 'N-HOU',
    description:
      'Implies `tabs=need`: read one tab only. The value is a tab key (`all_results`, `all_needs` or an area code such as `N-HOU`); `page` and `limit` then page inside that tab. `need_tabs` holds that one tab. A key that names no tab of this search returns no `need_tabs`.',
  })
  @IsOptional()
  @Matches(/^(all_results|all_needs|N-[A-Z]{2,4})$/)
  need_tab?: string;
}

/** Sets `coords` from the validated `lat` and `lng`. */
export function withCoords<T extends V2SearchQueryDto>(dto: T): T {
  if (dto.lat !== undefined && dto.lng !== undefined) {
    dto.coords = [dto.lng, dto.lat];
  }
  return dto;
}
