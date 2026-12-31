import type {
  QueryDslQueryContainer,
  SearchRequest,
} from '@elastic/elasticsearch/lib/api/types';

/**
 * The request that counts the facets, or nothing when there is no facet to
 * count. `ids` limits the counts to the listed services.
 */
export function buildFacetRequest({
  index,
  preference,
  filters,
  ids,
  aggs,
}: {
  index: string;
  preference: string | undefined;
  filters: QueryDslQueryContainer[];
  ids: string[] | undefined;
  aggs: SearchRequest['aggs'];
}): SearchRequest | undefined {
  if (!aggs || Object.keys(aggs).length === 0) return undefined;
  return {
    index,
    preference,
    size: 0,
    track_total_hits: false,
    query: {
      bool: {
        filter: [
          ...filters,
          ...(ids ? [{ ids: { values: [...new Set(ids)] } }] : []),
        ],
      },
    },
    aggs,
  };
}
