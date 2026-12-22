// The Region module's public surface. Other modules import from here, never
// from the files behind it.
export {
  REGIONS_INDEX,
  REGION_GEOMETRY_PATH,
  REGION_ID_PATTERN,
  regionIdMessage,
  unknownRegionsError,
} from './region.constants';
export {
  RegionService,
  type GeocodeHit,
  type NamedRegion,
  type NameSlices,
} from './region.service';
export { RegionReachService } from './region-reach.service';
export {
  MAX_REACH_MILES,
  RegionReachQueryDto,
  RegionDetailDto,
  RegionSummaryDto,
  RegionIdParamDto,
  StateRegionsQueryDto,
  StateRegionsResponseDto,
} from './dto';
export { LatLngDto } from './dto';
export type { RegionType } from './dto';
export { STATE_NAMES } from './state-names';
export { STATE_CODE_BY_FIPS } from './state-fips';
export { RegionInternalModule, RegionServiceModule } from './region.module';
