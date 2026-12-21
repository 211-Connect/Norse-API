import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsInt,
  IsIn,
  Max,
  Min,
  IsOptional,
  IsString,
  Matches,
  Validate,
  ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import {
  IsQueryWithinMaxLengthConstraint,
  SearchResourcesQueryDto,
} from '../../../search/dto/search-query.dto';
import {
  RELEVANCE_CUTOFF_VALUES,
  RelevanceCutoffValue,
} from '../../../search/internal/relevance-cutoff/types';
import { MAX_QUERY_LENGTH } from '../../../search/internal/query-log';
import { NX, isKnownCode, isTier1, isTier2 } from '../../rules/sune';

export const V2_URGENCY_CODES = [
  'U-0',
  'U-1',
  'U-2',
  'U-3',
  'U-4',
  'U-X',
] as const;
export const V2_CRISIS_VALUES = [
  'yes',
  'no',
  'unanswered',
  'declined',
] as const;

export const V2_CLARIFY_VALUES = ['auto', 'never'] as const;
export const V2_TOWN_VALUES = ['auto', 'off'] as const;
export const V2_AUTOCORRECT_VALUES = ['auto', 'off'] as const;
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

/** `"lon,lat"` to `[lon, lat]`; anything else is left as is for the validator. */
export function toCoords(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const parts = value.split(',');
  if (parts.length !== 2 || parts.some((p) => p.trim() === '')) return value;
  return parts.map((p) => Number(p));
}

@ValidatorConstraint({ name: 'isCoords', async: false })
class CoordsConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (!Array.isArray(value) || value.length !== 2) return false;
    const [lon, lat] = value as unknown[];
    return (
      typeof lon === 'number' &&
      typeof lat === 'number' &&
      Number.isFinite(lon) &&
      Number.isFinite(lat) &&
      lon >= -180 &&
      lon <= 180 &&
      lat >= -90 &&
      lat <= 90
    );
  }
  defaultMessage(): string {
    return 'coords must be longitude,latitude with longitude -180 to 180 and latitude -90 to 90';
  }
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

/** A need code carries one mark. The old `passed_needs` counts as `not_needed`. */
@ValidatorConstraint({ name: 'needsHaveOneMark', async: false })
class NeedsHaveOneMarkConstraint implements ValidatorConstraintInterface {
  private overlap(object: unknown): string | undefined {
    const o = object as Record<string, unknown>;
    const codes = (key: string): string[] => {
      const v = o[key];
      return Array.isArray(v) ? (v as string[]) : [];
    };
    const lists = MARK_LISTS.map((name) => ({
      name,
      codes: new Set([
        ...codes(name),
        ...(name === 'not_needed' ? codes('passed_needs') : []),
      ]),
    }));
    for (let i = 0; i < lists.length; i++) {
      for (let j = i + 1; j < lists.length; j++) {
        const code = [...lists[i].codes].find((c) => lists[j].codes.has(c));
        if (code) {
          return `${code} is in ${lists[i].name} and ${lists[j].name}; send each need code in one list`;
        }
      }
    }
    return undefined;
  }
  validate(_value: unknown, args: ValidationArguments): boolean {
    return this.overlap(args.object) === undefined;
  }
  defaultMessage(args: ValidationArguments): string {
    return this.overlap(args.object) ?? 'a need code is in two lists';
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

/**
 * Query of `GET /v2/search`: the v1 search parameters (location, paging, sort,
 * cutoff, filters) minus `query_type` (v2 always runs hybrid), plus the v2-only
 * fields. Draft until the v2 ADR (ISS-2493).
 */
export class V2SearchQueryDto extends OmitType(SearchResourcesQueryDto, [
  'query_type',
  'query',
  'coords',
  'relevance_cutoff',
] as const) {
  // v1 drops a malformed coords value and passes any number through, so
  // `Infinity,0` was a 500 and `200,100` searched an impossible point (break
  // run 2026-11-14). v2 keeps the v1 format and rejects the rest with a 400.
  @ApiPropertyOptional({
    type: String,
    description:
      'Comma-delimited longitude,latitude. Longitude -180 to 180, latitude -90 to 90. Anything else is a 400.',
    example: '-120.740135,47.751076',
  })
  @IsOptional()
  @Transform(({ value }) => toCoords(value))
  @Validate(CoordsConstraint)
  coords?: [number, number];

  // v1 keeps @Min(25); v2 takes 1 to 300 (Lucas 2026-11-17).
  @ApiPropertyOptional({
    minimum: 1,
    maximum: 300,
    default: 25,
    description:
      'Hits per page. With `group_by=service` it counts every hit in the page, leaders and followers together. A group never splits across pages, so the last page can hold fewer. `hits.total` counts every hit the pages show, leaders and followers, so the number of pages is `ceil(hits.total / limit)` and the last page is never empty. With `followers_per_service=0`, `limit` and `hits.total` count services.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(300)
  limit: number = 25;

  @ApiPropertyOptional({
    enum: RELEVANCE_CUTOFF_VALUES,
    description:
      'Trims low-relevance results. Absent: `on`, unless the tenant setting `cutoff_window` is `off`, then `off`. `off` always returns the full matched set; `on` trims when there is query text. Empty query: always off. See v1 for the rule.',
  })
  @IsOptional()
  @IsEnum(RELEVANCE_CUTOFF_VALUES)
  relevance_cutoff?: RelevanceCutoffValue;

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
  @Validate(NeedsHaveOneMarkConstraint)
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
  unanswered?: string[];

  @ApiPropertyOptional({
    type: [String],
    deprecated: true,
    description:
      'Old name of `not_needed`. Read for one release; the two lists merge.',
  })
  @IsOptional()
  @Transform(({ value }) => toCodeList(value))
  @IsArray()
  @Validate(IsSelectableNeedCodeConstraint)
  passed_needs?: string[];

  @ApiPropertyOptional({
    enum: V2_URGENCY_CODES,
    description:
      'Urgency the caller confirmed. `U-X` means the person skipped the question: no urgency is used and the question is not sent again. `U-1` to `U-4` hide the emergency card, also on a keyword floor hit. `U-0` is the old form of `crisis=yes`.',
  })
  @IsOptional()
  @IsIn(V2_URGENCY_CODES)
  urgency?: (typeof V2_URGENCY_CODES)[number];

  @ApiPropertyOptional({
    enum: V2_CRISIS_VALUES,
    description:
      '`yes`: danger, the hotline card (same as `urgency=U-0`, and it wins over another urgency). `no`: the person is not in a crisis; the crisis pins and the danger question are dropped and the urgency question comes next. `unanswered`: the person skipped the danger question; the pins stay and the question is not sent again. `declined` is the old name of `no`. An explicit `urgency=U-0` still pins.',
  })
  @IsOptional()
  @IsIn(V2_CRISIS_VALUES)
  crisis?: (typeof V2_CRISIS_VALUES)[number];

  @ApiPropertyOptional({
    enum: V2_CLARIFY_VALUES,
    default: 'auto',
    description:
      '`auto` returns clarification questions. `never` keeps only the emergency question.',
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
      '`service` returns one leader hit per service, the nearest copy first, with some of its other locations as follower hits right after it (`folded: true`). A quarter of the page (rounded up) is leaders. Followers fill the rest, dealt evenly across the services on the page in rank order, at most 3 per service for a coordinates search and 10 for a `region` search. `location` returns a flat list of service locations. The server folds only when service folding is switched on; `grouped_by` in the response says which unit came back.',
  })
  @IsOptional()
  @IsIn(V2_GROUP_BY_VALUES)
  group_by: (typeof V2_GROUP_BY_VALUES)[number] = 'service';

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 10,
    type: Number,
    description:
      'Folded responses only (`grouped_by` is `service`). Follower hits per service, capped by the search mode: 3 with `coords`, 10 with `region`. Absent: the mode cap. A value above the mode cap is accepted and capped (7 with `coords` gives 3). `hits.total` counts the leaders and followers the pages deal, so the number of pages is `ceil(hits.total / limit)`. `0`: one hit per service. `limit` and `hits.total` both count services, so the number of pages is `ceil(hits.total / limit)`. Every hit is a leader and no hit is `folded`. `group_total` says how many other locations passed the follower rules; those locations are not in the response. Use `0` to answer "which service" first and "which location" second. The leader is the nearest location only when `coords` is sent; without `coords` it is the location with the best match. To list the other locations of a service, call again with a higher value, with `group_by=location`, or use `/v2/search/pins`. Ignored with `group_by=location` and by `/v2/search/pins`. A value outside 0 to 10, or a blank value, is a 400.',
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
