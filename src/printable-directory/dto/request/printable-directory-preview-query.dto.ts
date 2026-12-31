import { ApiPropertyOptional } from '@nestjs/swagger';
import { ResourceViewQueryDto } from 'src/resource/dto/resource-view.query.dto';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class PrintableDirectoryPreviewQueryDto extends ResourceViewQueryDto {
  @ApiPropertyOptional({
    description:
      'Locale override for preview rendering (fallback: header accept-language)',
    example: 'en',
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  locale?: string;
}
