import { ParameterBadRequestException } from '../../../common/errors/api-error';
import type { RegionReachService, RegionService } from 'src/region/internal';
import type { SearchConfigCache } from 'src/cms-config/types/search-config-cache';
import type { SearchResourcesQueryDto } from '../../dto/search-query.dto';
import type { ResolvedLocationDto } from '../../dto/search-response.dto';
import {
  AreaFilter,
  MAX_AREA_DISTANCE_MI,
  tenantRadiusMatch,
  tenantUnlocated,
} from './area-match';

/**
 * Settles an area search (`region`) for every search path, v1 and v2: checks
 * the Regions exist (`getSummaries` throws a 400 otherwise), fills
 * `radius_match`/`unlocated` from the tenant's CMS search settings when the
 * caller left them out, and with `distance` > 0 loads each Region grown by
 * that many miles, and each Region's core for the "Area only" service-area
 * test — see docs/area-search.md. `opts.unlocated` replaces the tenant's
 * `unlocated` default. `area_match` is ignored (deprecated). No `region`: no area,
 * and no dependency is called.
 */
export async function resolveArea(
  query: Pick<
    SearchResourcesQueryDto,
    'region' | 'distance' | 'radius_match' | 'unlocated'
  >,
  regionService: Pick<RegionService, 'getSummaries'>,
  regionReach: Pick<RegionReachService, 'reach' | 'outline' | 'core'>,
  searchConfig: () => Promise<SearchConfigCache>,
  opts: { unlocated?: AreaFilter['unlocated']; outlines?: boolean } = {},
): Promise<{ area?: AreaFilter; resolved?: ResolvedLocationDto }> {
  if (!query.region?.length) return {};

  const distance = query.distance ?? 0;
  if (distance > MAX_AREA_DISTANCE_MI) {
    throw ParameterBadRequestException.naming(
      'distance',
      'invalid_value',
      `distance must be at most ${MAX_AREA_DISTANCE_MI} with region`,
    );
  }

  const [regions, config, outlines] = await Promise.all([
    regionService.getSummaries(query.region),
    searchConfig(),
    opts.outlines
      ? Promise.all(query.region.map((id) => regionReach.outline(id)))
      : undefined,
  ]);
  // After getSummaries: an unknown id is a 400 before any outline is grown
  // or shrunk.
  const [reach, cores] = await Promise.all([
    distance > 0
      ? Promise.all(query.region.map((id) => regionReach.reach(id, distance)))
      : undefined,
    Promise.all(query.region.map((id) => regionReach.core(id))),
  ]);
  const area: AreaFilter = {
    regionIds: query.region,
    distance,
    radiusMatch: query.radius_match ?? tenantRadiusMatch(config),
    unlocated: query.unlocated ?? opts.unlocated ?? tenantUnlocated(config),
    ...(reach && { reach }),
    ...(outlines && { outlines }),
    ...(cores.some(Boolean) && { cores }),
  };
  return {
    area,
    resolved: {
      regions,
      distance,
      radius_match: area.radiusMatch,
      unlocated: area.unlocated,
    },
  };
}
