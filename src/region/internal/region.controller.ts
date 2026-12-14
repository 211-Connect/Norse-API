import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
  Version,
} from '@nestjs/common';
import {
  ApiExcludeController,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiSecurity,
} from '@nestjs/swagger';
import {
  RegionDetailDto,
  RegionIdParamDto,
  RegionReachQueryDto,
  RegionSearchQueryDto,
  RegionSearchResponseDto,
} from './dto';
import { NotTenantScoped } from 'src/auth/gateway/gateway-principal';
import { GatewayOrInternalKeyGuard } from 'src/common/guards/gateway-or-internal-key.guard';
import { RegionReachService } from './region-reach.service';
import { RegionService } from './region.service';
import {
  PlaceDetailDto,
  PlaceListDto,
  PlaceListQueryDto,
  PlaceSlugParamDto,
} from './dto/place.dto';
import { V1_AND_LEGACY } from '../../common/versioning/api-version';
import { PinCheckRequestDto, PinCheckResponseDto } from './dto/pin-check.dto';

/**
 * Region typeahead and lookup for ServiceNet's Geography filter (ADR 0024)
 * and for gateway API clients. Unpublished: left out of the OpenAPI document
 * the Norse SDK is generated from. Regions are not tenant data, so the routes
 * are not tenant-scoped. A gateway API key (`x-api-key` through the gateway)
 * or the internal key (`x-internal-api-key`) is required; on a direct host
 * only the internal key works — see docs/internal-regions.md.
 */
@ApiSecurity('x-internal-api-key')
@ApiHeader({
  name: 'x-api-version',
  required: false,
  description: 'API version; defaults to 1 when omitted.',
  schema: { type: 'string', enum: ['1'], default: '1' },
})
@NotTenantScoped()
@UseGuards(GatewayOrInternalKeyGuard)
@Controller('internal/regions')
export class RegionController {
  constructor(
    private readonly regionService: RegionService,
    private readonly regionReach: RegionReachService,
  ) {}

  @Get()
  @Version(V1_AND_LEGACY)
  @ApiOperation({
    summary: 'Regions (states, counties, ZIPs) matching typed text, ranked.',
  })
  @ApiResponse({ status: 200, type: RegionSearchResponseDto })
  @ApiResponse({ status: 400, description: 'Invalid request' })
  @ApiResponse({ status: 502, description: 'Elasticsearch request failed' })
  @ApiResponse({ status: 503, description: 'Elasticsearch timed out' })
  search(
    @Query() query: RegionSearchQueryDto,
  ): Promise<RegionSearchResponseDto> {
    return this.regionService.search(query);
  }

  @Get('places')
  @Version(V1_AND_LEGACY)
  @ApiOperation({
    summary: 'List published Place Regions.',
    description:
      'Global catalog only; no tenant coverage. Sorted by slug and ID. Pagination is not a snapshot and a cursor must be reused with the same state filter.',
  })
  @ApiResponse({ status: 200, type: PlaceListDto })
  @ApiResponse({ status: 400, description: 'Invalid query or cursor' })
  @ApiResponse({
    status: 401,
    description: 'No gateway API key and no valid internal API key',
  })
  @ApiResponse({ status: 502, description: 'Elasticsearch request failed' })
  @ApiResponse({ status: 503, description: 'Elasticsearch timed out' })
  listPlaces(@Query() query: PlaceListQueryDto): Promise<PlaceListDto> {
    return this.regionService.listPlaces(query);
  }

  @Get('places/:slug')
  @Version(V1_AND_LEGACY)
  @ApiOperation({
    summary: 'Resolve a published Place by its canonical slug.',
    description:
      'Matches the current published canonical slug exactly. Historical, reserved and unpublished slugs are not resolved.',
  })
  @ApiResponse({ status: 200, type: PlaceDetailDto })
  @ApiResponse({ status: 400, description: 'Malformed slug' })
  @ApiResponse({
    status: 401,
    description: 'No gateway API key and no valid internal API key',
  })
  @ApiResponse({ status: 404, description: 'No such published Place' })
  @ApiResponse({ status: 502, description: 'Elasticsearch request failed' })
  @ApiResponse({ status: 503, description: 'Elasticsearch timed out' })
  getPlace(@Param() params: PlaceSlugParamDto): Promise<PlaceDetailDto> {
    return this.regionService.getPlace(params.slug);
  }

  @Post('pin-check')
  @HttpCode(200)
  @Version(V1_AND_LEGACY)
  @ApiOperation({
    summary:
      'For a batch of map pins: is the named town near, and is the pin inside its ZIP?',
    description:
      'For the geocoding pipeline (ISS-3043). Each pin gets every place in its state with the town name it gives, whether one lies within town_within_m metres, and whether the pin lies within zip_within_m metres of its ZIP. Facts only; the caller applies its own rule.',
  })
  @ApiResponse({ status: 200, type: PinCheckResponseDto })
  @ApiResponse({ status: 400, description: 'Invalid request' })
  @ApiResponse({
    status: 401,
    description: 'No gateway API key and no valid internal API key',
  })
  @ApiResponse({ status: 502, description: 'Elasticsearch request failed' })
  @ApiResponse({ status: 503, description: 'Elasticsearch timed out' })
  checkPins(@Body() body: PinCheckRequestDto): Promise<PinCheckResponseDto> {
    return this.regionService.checkPins(body);
  }

  @Get(':id')
  @Version(V1_AND_LEGACY)
  @ApiOperation({ summary: 'One Region with its boundary and attribution.' })
  @ApiResponse({ status: 200, type: RegionDetailDto })
  @ApiResponse({ status: 400, description: 'Malformed Region id' })
  @ApiResponse({ status: 404, description: 'No such Region' })
  @ApiResponse({ status: 502, description: 'Elasticsearch request failed' })
  @ApiResponse({ status: 503, description: 'Elasticsearch timed out' })
  get(
    @Param() params: RegionIdParamDto,
    @Query() query: RegionReachQueryDto,
  ): Promise<RegionDetailDto> {
    return this.regionReach.getWithReach(params.id, query.distance ?? 0);
  }
}

/** Runtime controller remains excluded from the public SDK document. */
@ApiExcludeController()
export class InternalRegionController extends RegionController {}
