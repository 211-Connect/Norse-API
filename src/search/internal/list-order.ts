import { SearchResourcesQueryDto } from '../dto/search-query.dto';

/**
 * The order of a list with no text, where `relevance` has nothing to rank by.
 * Picked needs keep it: their lists give the order.
 */
export const noTextOrder = ({
  sort,
  picks,
  taxonomy,
  coords,
  regionIds,
}: {
  sort: SearchResourcesQueryDto['sort'];
  picks: string[] | undefined;
  taxonomy: string[] | undefined;
  coords: number[] | undefined;
  regionIds: string[] | undefined;
}): SearchResourcesQueryDto['sort'] => {
  if (picks?.length || (sort && sort !== 'relevance')) return sort;
  const fromPoint = taxonomy?.length || !regionIds?.length;
  return coords && fromPoint ? 'distance' : 'organization';
};
