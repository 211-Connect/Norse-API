import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsAlpha,
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsNumberString,
  IsOptional,
  IsString,
  IsUppercase,
  Length,
  Max,
  Min,
} from 'class-validator';
import { V2_URGENCY_CODES } from '../../../v2/search/dto/v2-search-query.dto';
import type { UrgencyCode } from '../../../v2/rules/types';
import {
  NEED_CODE_MAX_LENGTH,
  NEEDS_MAX,
  NEED_SOURCES,
  NEED_STATES,
  URGENCY_SOURCES,
  URGENCY_STATES,
} from '../analytics-event.constants';

const NEED_CODE_DESCRIPTION =
  'SUNE need code, e.g. N-FOD-01. Open string: the SUNE list changes without a contract change.';

/** One need as v2 returned it (NeedState in src/v2/rules/types.ts; the response DTO calls code `value`). */
export class NeedStateDto {
  @ApiProperty({
    minLength: 1,
    maxLength: NEED_CODE_MAX_LENGTH,
    description: NEED_CODE_DESCRIPTION,
  })
  @IsString()
  @Length(1, NEED_CODE_MAX_LENGTH)
  code: string;

  @ApiProperty({
    enum: NEED_STATES,
    description: 'use boosts results; ask is offered as a question option.',
  })
  @IsIn(NEED_STATES)
  state: (typeof NEED_STATES)[number];

  @ApiProperty({ enum: NEED_SOURCES })
  @IsIn(NEED_SOURCES)
  source: (typeof NEED_SOURCES)[number];

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 1,
    description: 'Model score, inferred needs only.',
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  confidence?: number;
}

/** The search's one urgency as v2 returned it (UrgencyState in src/v2/rules/types.ts). */
export class UrgencyStateDto {
  @ApiProperty({ enum: V2_URGENCY_CODES })
  @IsIn(V2_URGENCY_CODES)
  value: UrgencyCode;

  @ApiProperty({ enum: URGENCY_SOURCES })
  @IsIn(URGENCY_SOURCES)
  source: (typeof URGENCY_SOURCES)[number];

  @ApiProperty({ enum: URGENCY_STATES })
  @IsIn(URGENCY_STATES)
  state: (typeof URGENCY_STATES)[number];
}

/** The v2 needs, passed_needs and urgency as the engine read them (`marksOf`). */
export class SearchRequestDto {
  @ApiProperty({ type: [String], description: NEED_CODE_DESCRIPTION })
  @IsArray()
  @ArrayMaxSize(NEEDS_MAX)
  @IsString({ each: true })
  @Length(1, NEED_CODE_MAX_LENGTH, { each: true })
  needs: string[];

  @ApiProperty({ type: [String], description: NEED_CODE_DESCRIPTION })
  @IsArray()
  @ArrayMaxSize(NEEDS_MAX)
  @IsString({ each: true })
  @Length(1, NEED_CODE_MAX_LENGTH, { each: true })
  passedNeeds: string[];

  @ApiPropertyOptional({ enum: V2_URGENCY_CODES, nullable: true })
  @IsOptional()
  @IsIn(V2_URGENCY_CODES)
  urgency?: UrgencyCode | null;
}

/** Where the person is, at zip and county level only, never coordinates. */
export class UserPlaceDto {
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    minLength: 5,
    maxLength: 5,
    example: '98901',
  })
  @IsOptional()
  @IsNumberString({ no_symbols: true })
  @Length(5, 5)
  zip?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  city?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  county?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    minLength: 5,
    maxLength: 5,
    example: '53077',
  })
  @IsOptional()
  @IsNumberString({ no_symbols: true })
  @Length(5, 5)
  countyFips?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    minLength: 2,
    maxLength: 2,
    example: 'WA',
  })
  @IsOptional()
  @IsAlpha()
  @IsUppercase()
  @Length(2, 2)
  state?: string | null;
}

/** Where help is wanted. Every field is optional: a v1 search may know only zip and county. */
export class SearchPlaceDto extends UserPlaceDto {
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'How the place was given, e.g. radius. Open string.',
  })
  @IsOptional()
  @IsString()
  mode?: string | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 0,
    description: 'Search radius in miles; 0 means no radius.',
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  distance?: number | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Coarse grid cell of the search point, e.g. 46.60,-120.51.',
  })
  @IsOptional()
  @IsString()
  cell?: string | null;
}

/**
 * Which Norse-API internal caches answered this search: true a hit, false a
 * miss, left out when the cache was not used. The names follow the span attributes.
 */
export class CacheHitsDto {
  @ApiPropertyOptional({
    description: 'v2 search classification (v2.classify.cache_hit).',
  })
  @IsOptional()
  @IsBoolean()
  classify?: boolean;

  @ApiPropertyOptional({
    description: 'Hybrid search query embedding (hybrid.embed_cache_hit).',
  })
  @IsOptional()
  @IsBoolean()
  embedding?: boolean;

  @ApiPropertyOptional({
    description: 'Stored v2 answer (v2.answer_cache_hit).',
  })
  @IsOptional()
  @IsBoolean()
  answer?: boolean;
}
