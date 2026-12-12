import { ApiExtraModels, ApiProperty, getSchemaPath } from '@nestjs/swagger';
import { REFUSAL_REASONS, RefusalReason } from '../lineage.types';

export class CandidateDto {
  @ApiProperty() column!: string;
  @ApiProperty({ type: String, nullable: true }) rawValue!: string | null;
}

export class ExplanationDto {
  @ApiProperty({
    description: 'PROV_RECORD_LINEAGE.SOURCE_TABLE_ID as stored.',
  })
  sourceTable!: string;
  @ApiProperty() sourceRecordId!: string;
  @ApiProperty({ type: () => [CandidateDto] }) candidates!: CandidateDto[];
  @ApiProperty({ type: String, nullable: true }) matchedColumn!: string | null;
  @ApiProperty({ type: String, nullable: true }) transformation!: string | null;
}

export class RefusalDto {
  @ApiProperty({ enum: REFUSAL_REASONS }) reason!: RefusalReason;
  @ApiProperty() detail!: string;
  @ApiProperty({
    description:
      'True when a writer run in progress can cause it: re-ask once the epoch moves. Seen again under a new epoch, it is final.',
  })
  settles!: boolean;
}

export class WriteBackTargetDto {
  @ApiProperty() table!: string;
  @ApiProperty() recordId!: string;
  @ApiProperty() column!: string;
}

export class EligibleDto {
  @ApiProperty({ enum: [true] }) eligible!: true;
  @ApiProperty({ type: () => WriteBackTargetDto }) target!: WriteBackTargetDto;
}

export class RefusedDto {
  @ApiProperty({ enum: [false] }) eligible!: false;
  @ApiProperty({ type: () => RefusalDto }) refusal!: RefusalDto;
}

@ApiExtraModels(EligibleDto, RefusedDto)
export class CellResultDto {
  @ApiProperty() key!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The writer run whose row lineage answered.',
  })
  epoch!: string | null;
  @ApiProperty({ type: String, nullable: true }) contributor!: string | null;
  @ApiProperty({ type: () => ExplanationDto, nullable: true })
  explanation!: ExplanationDto | null;
  @ApiProperty({
    oneOf: [
      { $ref: getSchemaPath(EligibleDto) },
      { $ref: getSchemaPath(RefusedDto) },
    ],
  })
  eligibility!: EligibleDto | RefusedDto;
}

export class ProvenanceResponseDto {
  @ApiProperty({
    type: () => [CellResultDto],
    description: 'In request order.',
  })
  results!: CellResultDto[];
}
