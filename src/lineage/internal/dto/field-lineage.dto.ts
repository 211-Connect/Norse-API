import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class FieldLineageParamsDto {
  @ApiProperty({ description: 'The Resource Writer.', maxLength: 64 })
  @IsString()
  @MaxLength(64)
  @Matches(/^[A-Za-z0-9-]+$/)
  resourceWriterId!: string;
}

export class FieldLineageQueryDto {
  @ApiPropertyOptional({
    example: 'AIRTABLE_',
    description:
      "The writer's source-table prefix, as Record Push's lineage spec names it. Without it, source tables are those the lineage reads from a *_SOURCE database.",
  })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z][A-Z0-9_]{0,63}$/)
  sourcePrefix?: string;
}

export class FieldLineageColumnDto {
  @ApiProperty({ description: 'The HSDS table (dbt model).' }) table!: string;
  @ApiProperty() column!: string;
  @ApiProperty({
    enum: ['copy', 'id', 'transformed', 'constant', 'untraceable'],
    description:
      'Record Push sends only copies. untraceable: the lineage was written before the producer stored traces.',
  })
  verdict!: 'copy' | 'id' | 'transformed' | 'constant' | 'untraceable';
  @ApiProperty({
    type: [String],
    description: 'Source columns counted, "TABLE.COLUMN".',
  })
  sources!: string[];
  @ApiProperty({ type: String, nullable: true }) transformation!: string | null;
  @ApiProperty({
    type: [String],
    nullable: true,
    description:
      'A fallback column\'s sources, first-read first ("TABLE.COLUMN"): the writer publishes the first non-empty. Null when the column is not a fallback. Record Push places a new record\'s value in the first (ISS-3096).',
  })
  fallback!: string[] | null;
  @ApiProperty({
    type: [String],
    nullable: true,
    example: ['AIRTABLE_RESOURCE.PHONES'],
    description:
      'Source link fields, nearest first ("TABLE.FIELD"). For an id column, how its row came to belong to the record it names, by unpacking that field\'s link list or joining on it (ISS-3107). For a copy column, the link field whose linked record the value was read from (ISS-3117). Null for a transformed or constant column, or for lineage stored before links. Record Push generates a link field from the column whose first link is that field.',
  })
  links!: string[] | null;
}

export class FieldLineageBindingDto {
  @ApiProperty() entityType!: string;
  @ApiProperty() appField!: string;
  @ApiProperty() table!: string;
  @ApiProperty() column!: string;
  @ApiProperty({ enum: ['direct_match', 'translation_binding'] })
  strategy!: string;
}

export class FieldLineageResponseDto {
  @ApiProperty() schema!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The newest writer run with row lineage; also the ETag.',
  })
  epoch!: string | null;
  @ApiProperty({ type: () => [FieldLineageColumnDto] })
  columns!: FieldLineageColumnDto[];
  @ApiProperty({ type: () => [FieldLineageBindingDto] })
  bindings!: FieldLineageBindingDto[];
}
