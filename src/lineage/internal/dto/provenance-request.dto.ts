import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

/**
 * Cells per request. Cells are evaluated one by one (about 0.13 s each on dev, 2026-12-13), so
 * 50 cells take about 7 s; ISS-2999 makes batches set-based and raises this.
 */
export const MAX_CELLS = 50;

export class RecordRefDto {
  @ApiProperty({
    enum: ['staging', 'search'],
    description:
      'Which id space `id` is in. Staging and search ids look alike, so the service never guesses.',
  })
  @IsIn(['staging', 'search'])
  space!: 'staging' | 'search';

  @ApiProperty({ description: 'The record id in that space.', maxLength: 128 })
  @IsString()
  @MaxLength(128)
  @Matches(/^[A-Za-z0-9_.:-]+$/)
  id!: string;
}

export class ProvenanceCellDto {
  @ApiProperty({ description: 'Echoed on the result.', maxLength: 256 })
  @IsString()
  @MaxLength(256)
  key!: string;

  @ApiProperty({
    description: 'The Resource Writer whose record this is.',
    maxLength: 64,
  })
  @IsString()
  @MaxLength(64)
  @Matches(/^[A-Za-z0-9-]+$/)
  resourceWriterId!: string;

  @ApiProperty({
    example: 'service',
    description: 'HSDS entity type, lower case.',
  })
  @IsString()
  @Matches(/^[a-z][a-z_]{0,63}$/)
  entityType!: string;

  @ApiProperty({ type: () => RecordRefDto })
  @ValidateNested()
  @Type(() => RecordRefDto)
  record!: RecordRefDto;

  @ApiProperty({
    example: 'APPLICATION_PROCESS',
    description: 'An upper-case app field.',
  })
  @IsString()
  @Matches(/^[A-Z][A-Z0-9_]{0,127}$/)
  field!: string;

  @ApiPropertyOptional({
    example: 'ORGANIZATION.NAME',
    nullable: true,
    description: 'A path inside an object field; starts with the field.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z][A-Z0-9_]*(\[\])?(\.[A-Za-z0-9_]+(\[\])?)*$/)
  path?: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The text the person saw; null when it was empty.',
  })
  @ValidateIf((o: ProvenanceCellDto) => o.shownValue !== null)
  @IsString()
  @MaxLength(100_000)
  shownValue!: string | null;
}

export class ProvenanceRequestDto {
  @ApiProperty({
    type: () => [ProvenanceCellDto],
    minItems: 1,
    maxItems: MAX_CELLS,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_CELLS)
  @ValidateNested({ each: true })
  @Type(() => ProvenanceCellDto)
  cells!: ProvenanceCellDto[];
}
