import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { REGION_ID_PATTERN, regionIdMessage } from 'src/region/internal';
import {
  AREA_MATCH_VALUES,
  AreaMatch,
} from 'src/search/internal/area/area-match';

export class PrintableDirectoryCoordsDto {
  @ApiPropertyOptional({
    type: Number,
    minimum: -90,
    maximum: 90,
    example: 47.6062,
  })
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude: number;

  @ApiPropertyOptional({
    type: Number,
    minimum: -180,
    maximum: 180,
    example: -122.3321,
  })
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude: number;
}

export class PrintableDirectoryDefaultQueryConfigDto {
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 200,
    example: 'Seattle, WA',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  locationName?: string | null;

  @ApiPropertyOptional({
    type: PrintableDirectoryCoordsDto,
    nullable: true,
    example: { latitude: 47.6062, longitude: -122.3321 },
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => PrintableDirectoryCoordsDto)
  coords?: PrintableDirectoryCoordsDto | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 0,
    maximum: 1000,
    example: 25,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000)
  radius?: number | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'county:53077',
    description:
      'Region the directory is scoped to (`region` on GET /search), for an ' +
      'area default location such as a county or city. When set, query ' +
      'sources without their own location search this Region, and `radius` ' +
      'is miles past its outline (at most 100; null searches the Region ' +
      'only); `coords` is then only the origin for distance sort. See ' +
      'docs/area-search.md.',
  })
  @IsOptional()
  @IsString()
  @Matches(REGION_ID_PATTERN, { message: regionIdMessage })
  regionId?: string | null;

  @ApiPropertyOptional({
    enum: AREA_MATCH_VALUES,
    nullable: true,
    deprecated: true,
    description:
      'Deprecated and ignored (sending it adds a `Deprecation: true` ' +
      'response header); kept so older clients still validate. Area searches ' +
      'list resources serving or located in the Region.',
  })
  @IsOptional()
  @IsIn(AREA_MATCH_VALUES)
  areaMatch?: AreaMatch | null;
}
