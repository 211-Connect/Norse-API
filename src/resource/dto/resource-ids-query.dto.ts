import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const RESOURCE_IDS_DEFAULT_LIMIT = 5000;
export const RESOURCE_IDS_MAX_LIMIT = 10000;

export class ResourceIdsQueryDto {
  @ApiPropertyOptional({
    description:
      'Opaque cursor: the `nextCursor` of the previous page for the same tenant. Omit for the first page.',
    maxLength: 1024,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  cursor?: string;

  @ApiPropertyOptional({
    description: 'Page size.',
    type: Number,
    minimum: 1,
    maximum: RESOURCE_IDS_MAX_LIMIT,
    default: RESOURCE_IDS_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(RESOURCE_IDS_MAX_LIMIT)
  limit?: number;
}
