import type { RegionSummaryDto } from 'src/region/internal';
import type { V2RegionDto, V2RegionType } from '../dto/v2-search-response.dto';

export function toV2Region(region: RegionSummaryDto): V2RegionDto {
  const { id, name, state, centroid } = region;
  return {
    id,
    // resolveTown only keeps place, county and ZIP candidates, so the cast is safe.
    type: region.type as V2RegionType,
    name,
    state,
    ...(centroid && { centroid }),
  };
}
