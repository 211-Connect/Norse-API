import type { V2RegionDto, V2RegionType } from '../dto/v2-search-response.dto';
import type { TypedPlace } from './detect';

export function toV2Region(region: TypedPlace): V2RegionDto {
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
