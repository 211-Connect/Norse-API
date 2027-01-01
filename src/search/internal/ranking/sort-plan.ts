import type { SearchResourcesQueryDto } from '../../dto/search-query.dto';
import type { AreaFilter, ReachGeometry } from '../area/area-match';

type SortBy = SearchResourcesQueryDto['sort'];

export const isByRelevance = (sort: SortBy): boolean =>
  (sort ?? 'relevance') === 'relevance';

/** Relevance, or distance without a point (it falls back to relevance). */
export const ordersByFusion = (
  sort: SortBy,
  coords: number[] | undefined,
): boolean =>
  isByRelevance(sort) || (sort === 'distance' && coords?.length !== 2);

/** What the sort, the search point and the area say about the order of the list. */
export function sortPlanOf({
  sort,
  coords,
  area,
}: {
  sort: SortBy;
  coords: number[] | undefined;
  area: Pick<AreaFilter, 'regionIds' | 'outlines'> | undefined;
}) {
  const hasPoint = coords !== undefined && coords.length === 2;
  const hasRegions = Boolean(area?.regionIds.length);
  // sort=distance with a search point: nearest first. A service with no
  // map point (virtual, hotline) is not hidden (Lucas 2026-11-23, David on
  // PR #364, ADR 0039 Decision 83). Its sort value is Infinity, so it ranks
  // at the fixed distance after every service with a point; the summed path
  // gives the same service `virtualDistanceWeight()`. Nothing is filtered, so
  // the counts and the page total agree.
  const strictDistance = sort === 'distance' && hasPoint;
  const orderedByFusion = ordersByFusion(sort, coords);
  const presentOutlines = area?.outlines?.filter(
    (outline): outline is ReachGeometry => outline !== null,
  );
  const outlines = presentOutlines?.length ? presentOutlines : undefined;
  // Near-you list: sort relevance with a point and no area (plan rule 2).
  const nearYou = isByRelevance(sort) && hasPoint && !hasRegions;
  return {
    orderedByFusion,
    outlines,
    nearYou,
    bestFirst: orderedByFusion && !(sort === 'distance' && outlines),
    strictDistance,
    wantsMeters: (nearYou || strictDistance) && !hasRegions,
  };
}
