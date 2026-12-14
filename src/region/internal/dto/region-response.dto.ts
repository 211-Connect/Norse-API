import { ApiProperty } from '@nestjs/swagger';
import { REGION_TYPES, RegionType } from './region-search-query.dto';

export class LatLngDto {
  @ApiProperty({ example: 39.0086 })
  lat: number;

  @ApiProperty({ example: -94.3462 })
  lng: number;
}

export class RegionSummaryDto {
  @ApiProperty({ example: 'county:29095' })
  id: string;

  @ApiProperty({ enum: REGION_TYPES })
  type: RegionType;

  @ApiProperty({ example: 'Jackson County, MO' })
  name: string;

  @ApiProperty({ example: 'MO', description: 'Postal code of the state.' })
  state: string;

  @ApiProperty({
    type: LatLngDto,
    required: false,
    description: 'A representative point, e.g. to bias an address search.',
  })
  centroid?: LatLngDto;
}

export class RegionSearchResponseDto {
  @ApiProperty({ type: [RegionSummaryDto] })
  items: RegionSummaryDto[];
}

export class RegionAttributionDto {
  @ApiProperty()
  text: string;

  @ApiProperty({ required: false })
  url?: string;
}

/** The next larger Region a search can widen to. */
export class RegionParentDto {
  @ApiProperty({ example: 'county:53033' })
  id: string;

  @ApiProperty({ enum: ['state', 'county'] })
  type: 'state' | 'county';

  @ApiProperty({ example: 'King County, WA' })
  name: string;
}

export class RegionDetailDto extends RegionSummaryDto {
  @ApiProperty({ required: false, description: 'Counties only.' })
  fips?: string;

  @ApiProperty({ required: false, description: 'ZIPs only.' })
  zip?: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'GeoJSON geometry (Polygon or MultiPolygon).',
  })
  geometry: Record<string, unknown>;

  @ApiProperty({
    required: false,
    description:
      'Miles the outline was grown by, as asked with `distance`. Absent ' +
      'without `distance` or with 0.',
    example: 10,
  })
  distance?: number;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    required: false,
    nullable: true,
    description:
      'With `distance` > 0: the outline grown by that many miles (GeoJSON ' +
      'Polygon or MultiPolygon), the shape `GET /search?region=&distance=` ' +
      'matches locations in. Simplified; it may reach a little past ' +
      '`distance`, never short of it. `null` when it could not be built (the ' +
      'search then uses the outline only).',
  })
  reach_geometry?: Record<string, unknown> | null;

  @ApiProperty({
    type: RegionAttributionDto,
    required: false,
    description: 'Present when the source licence requires it; show it.',
  })
  attribution?: RegionAttributionDto;

  @ApiProperty({
    type: RegionParentDto,
    required: false,
    nullable: true,
    description:
      "The next larger Region, to widen a search to: a place's county (the " +
      'one containing its centroid, as `GET /regions` gives `county_id`) or ' +
      "its state when no county contains it; a county's or ZIP's state. " +
      '`null` for a state, or when it could not be found. Only ' +
      '`GET /regions/:id` sets it.',
  })
  parent?: RegionParentDto | null;
}
