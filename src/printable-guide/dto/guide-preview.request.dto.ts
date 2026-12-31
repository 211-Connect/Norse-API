import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  REGION_ID_PATTERN,
  regionIdMessage,
} from 'src/region/internal/region.constants';

/** Limits that keep one public request to a bounded number of searches. */
export const GUIDE_MAX_SECTIONS = 20;
export const GUIDE_MAX_SOURCES_PER_SECTION = 10;
export const GUIDE_MAX_RESOURCES_PER_SECTION = 100;

export class GuidePreviewSourceDto {
  @ApiProperty({ enum: ['taxonomy', 'text'], example: 'taxonomy' })
  @IsIn(['taxonomy', 'text'])
  queryType: 'taxonomy' | 'text';

  @ApiProperty({
    description: 'Comma-separated taxonomy codes, or the text to search for',
    example: 'BH-3800.7000',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  query: string;
}

export class GuidePreviewSectionDto {
  @ApiProperty({
    description: "The template's section id, echoed in the response",
    example: '6b1fe009b5ef9b3ccf4fa0b9',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  id: string;

  @ApiProperty({
    description: 'Heading in the requested locale',
    example: 'Rent help',
  })
  @IsString()
  @MaxLength(200)
  heading: string;

  @ApiPropertyOptional({ description: 'Description in the requested locale' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @ApiProperty({ minimum: 1, maximum: GUIDE_MAX_RESOURCES_PER_SECTION })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(GUIDE_MAX_RESOURCES_PER_SECTION)
  maxResources: number;

  @ApiProperty({ type: [GuidePreviewSourceDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(GUIDE_MAX_SOURCES_PER_SECTION)
  @ValidateNested({ each: true })
  @Type(() => GuidePreviewSourceDto)
  sources: GuidePreviewSourceDto[];
}

export class GuidePreviewCoordsDto {
  @ApiProperty({ example: 47.2529 })
  @Type(() => Number)
  @IsLatitude()
  latitude: number;

  @ApiProperty({ example: -122.4443 })
  @Type(() => Number)
  @IsLongitude()
  longitude: number;
}

/**
 * A printable guide to resolve: its sections and their searches, as the
 * guide template in Norse's CMS has them, plus the area. Templates live in
 * Norse (Payload), so nothing is stored here.
 */
export class GuidePreviewRequestDto {
  @ApiPropertyOptional({
    description:
      'Area to search, as a Region id. Its shape is searched with the ' +
      "tenant's area-match settings, as on the search page.",
    example: 'county:53053',
  })
  @IsOptional()
  @IsString()
  @Matches(REGION_ID_PATTERN, { message: regionIdMessage })
  region?: string;

  @ApiPropertyOptional({
    type: GuidePreviewCoordsDto,
    description:
      'A point in the area: the origin for distances. Without a region, a ' +
      'radius search around it.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => GuidePreviewCoordsDto)
  coords?: GuidePreviewCoordsDto;

  @ApiPropertyOptional({
    description: 'Miles around coords when there is no region',
    minimum: 1,
    maximum: 200,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  distance?: number;

  @ApiPropertyOptional({
    default: true,
    description:
      'List a resource only in the first section, in order, that has it',
  })
  @IsOptional()
  @IsBoolean()
  removeDuplicates?: boolean = true;

  @ApiProperty({ type: [GuidePreviewSectionDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(GUIDE_MAX_SECTIONS)
  @ValidateNested({ each: true })
  @Type(() => GuidePreviewSectionDto)
  sections: GuidePreviewSectionDto[];
}
