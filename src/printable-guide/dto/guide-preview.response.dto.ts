import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PrintableDirectoryPreviewSectionResourceDto } from 'src/printable-directory/dto';

export class GuidePreviewSectionResponseDto {
  @ApiProperty({ description: "The request's section id" })
  id: string;

  @ApiProperty({ example: 'Rent help' })
  heading: string;

  @ApiProperty({ example: '' })
  description: string;

  @ApiProperty()
  maxResources: number;

  @ApiProperty({
    type: [PrintableDirectoryPreviewSectionResourceDto],
    description:
      'At most maxResources, in search relevance order, sources in order; ' +
      'without resources an earlier section has when removeDuplicates is on',
  })
  resources: PrintableDirectoryPreviewSectionResourceDto[];
}

export class GuidePreviewResponseDto {
  @ApiProperty({ example: 'en' })
  locale: string;

  @ApiPropertyOptional({ example: 'county:53053' })
  region?: string;

  @ApiProperty({ type: [GuidePreviewSectionResponseDto] })
  sections: GuidePreviewSectionResponseDto[];

  @ApiProperty({ example: '2026-12-14T10:00:00.000Z' })
  generatedAt: string;
}
