import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PhysicalAddressDto } from './search-response.dto';

export class SearchPinDto {
  @ApiProperty({ description: 'Document id, the same `_id` as a list hit.' })
  id: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description:
      'Present on v2 pins only. The service this location belongs to. Pins that share it are copies of one service.',
  })
  service_id?: string | null;

  @ApiProperty({ nullable: true, type: String })
  service_at_location_id: string | null;

  @ApiProperty({ nullable: true, type: String })
  name: string | null;

  @ApiProperty({ type: PhysicalAddressDto, nullable: true })
  physical_address: PhysicalAddressDto | null;

  @ApiProperty({
    type: [Number],
    minItems: 2,
    maxItems: 2,
    description: 'Longitude, latitude',
    example: [-77.43, 37.54],
  })
  coordinates: [number, number];

  @ApiPropertyOptional({
    type: String,
    description:
      'Present on a folded search. Pins and hits with the same `group_key` are locations of one service.',
  })
  group_key?: string;
}

export class SearchPinsResponseDto {
  @ApiProperty({
    description:
      'Located documents matching the search. Classic search counts up to 10000.',
  })
  total: number;

  @ApiProperty({ description: 'Whether matches past the pin limit were cut.' })
  truncated: boolean;

  @ApiProperty({ type: [SearchPinDto] })
  pins: SearchPinDto[];
}
