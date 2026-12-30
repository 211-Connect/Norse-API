import { Logger } from '@nestjs/common';
import type { HybridSearchResult } from 'src/search/hybrid-search.service';

const totalLogger = new Logger('V2SearchService');

/**
 * Hit total, or `null` ("not counted") when Elasticsearch sent a shape that
 * cannot be read. 0 would be wrong: finalize drops every needs question at 0.
 * Logs the shape type only, never the query (David, PR #279 review).
 */
const hitsTotal = (response: {
  search?: { hits?: { total?: unknown } };
}): number | null => {
  const total = response.search?.hits?.total;
  if (typeof total === 'number' && Number.isFinite(total)) return total;
  const value = (total as { value?: unknown } | null | undefined)?.value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  totalLogger.warn(
    `hits.total unreadable (${total === null ? 'null' : typeof total}); treated as not counted`,
  );
  return null;
};

/**
 * Hit total for the clarify counts: `null` ("not counted") when searchHybrid
 * flagged the total as unreadable (`totalCounted: false`), else `hitsTotal`.
 */
export const countedTotal = (response: {
  totalCounted?: false;
  serviceTotal?: number;
  search?: { hits?: { total?: unknown } };
}): number | null =>
  response.totalCounted === false
    ? null
    : (response.serviceTotal ?? hitsTotal(response));

/** The page is cut short (timeout, failed shard), or its total failed. */
export const isPartial = ({
  search,
  totalCounted,
}: Pick<HybridSearchResult, 'search' | 'totalCounted'>): boolean =>
  search.timed_out || search._shards.failed > 0 || totalCounted === false;

/** A weak match shows no results, no facets and no relevance cut (Lucas 2026-11-18). */
export function emptyResults<T extends HybridSearchResult>(
  response: Omit<T, 'needCounts' | 'judges'>,
): Omit<T, 'needCounts' | 'judges' | 'relevance_cutoff' | 'nearby' | 'list'> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { relevance_cutoff, nearby, list, ...rest } = response as Record<
    string,
    unknown
  >;
  return {
    ...rest,
    search: {
      ...(response as HybridSearchResult).search,
      hits: {
        total: { value: 0, relation: 'eq' },
        max_score: null,
        hits: [],
      },
    },
    facets: [],
  } as never;
}
