import { ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Min,
} from 'class-validator';

import { SearchFromCacheEventDto } from '../../../contract/dto/search-event.dto';

/** `region` as GET /search takes it: up to MAX_REGION_IDS (20) comma-separated ids. */
const REGION_MAX_LENGTH = 300;

/**
 * A cache-hit `search` as Norse posts it: the stored row
 * (SearchFromCacheEventDto) with every field Norse fills itself, but instead of
 * `place` the raw place input Norse sent to `GET /search` for these results,
 * and instead of `userPlace` the visitor's rounded location (the `user-coords`
 * cookie, as `x-user-coords` on a search). Norse never gets either resolved, so
 * AnalyticsIngestService resolves them with the same SearchPlaceService as for
 * a Norse-API search and stores the places, never the raw values.
 */
export class SearchCacheHitInputDto extends OmitType(SearchFromCacheEventDto, [
  'place',
  'userPlace',
] as const) {
  @ApiPropertyOptional({
    type: [Number],
    nullable: true,
    description:
      '`[longitude, latitude]` as sent in `coords`; used for `place`, never stored.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @IsNumber({ allowNaN: false, allowInfinity: false }, { each: true })
  coordinates?: number[] | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: REGION_MAX_LENGTH,
    description:
      'The Region id(s) sent as `region`; used for `place`, never stored.',
  })
  @IsOptional()
  @IsString()
  @Length(1, REGION_MAX_LENGTH)
  region?: string | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 0,
    description:
      'Miles, as sent in `distance`; used for `place`, never stored. Left out is 0, as GET /search reads it.',
  })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  distance?: number | null;

  @ApiPropertyOptional({
    type: [Number],
    nullable: true,
    description:
      '`[longitude, latitude]` of the visitor, from the `user-coords` cookie (rounded to about 1 km by the browser); used for `userPlace`, never stored. Left out or null when the visitor shared no location.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @IsNumber({ allowNaN: false, allowInfinity: false }, { each: true })
  userCoordinates?: number[] | null;
}
