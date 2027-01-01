import { Logger } from '@nestjs/common';
import type { HybridSearchResult } from 'src/search/hybrid-search.service';
import type { Decision, SearchCounts } from '../rules/types';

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

/** The part of a search result that the answer sends on. */
export type Page = Omit<
  HybridSearchResult,
  | 'judges'
  | 'needCounts'
  | 'urgentCount'
  | 'needCountsFailed'
  | 'totalCounted'
  | 'serviceTotal'
  | 'nameClaim'
  | 'crisisPinned'
  | 'crisisMore'
  | 'crisisPinsFailed'
  | 'groupedBy'
  | 'pins'
  | 'pinsFailed'
  | 'decided'
>;

/** What the person sees, and the counts that the questions read. */
export type Shown = {
  page: Page;
  groupedBy: HybridSearchResult['groupedBy'];
  pins: HybridSearchResult['pins'];
  crisisMore: HybridSearchResult['crisisMore'];
  /** The judges trust nothing that the text found. */
  weak: boolean;
  /** Weak, and the person answered no need question: the list is empty or holds crisis services only. */
  noMatch: boolean;
  /** The decision that the questions come from. */
  decision: Decision;
  counts: SearchCounts;
  countsFailed: boolean;
  /** Elasticsearch cut the page short. */
  partial: boolean;
};

/** The list as the search read it. */
export function shownList(
  read: HybridSearchResult,
  decision: Decision,
  weak: boolean,
): Shown {
  /* eslint-disable @typescript-eslint/no-unused-vars */
  const {
    judges,
    needCounts,
    urgentCount,
    needCountsFailed,
    totalCounted,
    serviceTotal,
    nameClaim,
    crisisPinned,
    crisisMore,
    crisisPinsFailed,
    groupedBy,
    pins,
    pinsFailed,
    decided,
    ...page
  } = read;
  /* eslint-enable @typescript-eslint/no-unused-vars */
  return {
    page,
    groupedBy,
    pins,
    crisisMore,
    weak,
    noMatch: false,
    decision,
    counts: {
      total: countedTotal(read),
      // by_code null means "not counted" (clarify=never, no codes asked, or
      // the count failed): every option is kept. An object means "counted";
      // the search fills 0 for each requested code the aggregation omits.
      by_code: needCounts ?? null,
      urgent: urgentCount ?? null,
    },
    countsFailed: needCountsFailed === true,
    partial: isPartial(read),
  };
}

/** A weak match shows no results, no facets and no relevance cut (Lucas 2026-11-18). */
function emptyPage(page: Page): Page {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { relevance_cutoff, nearby, list, ...rest } = page;
  return {
    ...rest,
    search: {
      ...page.search,
      hits: {
        total: { value: 0, relation: 'eq' },
        max_score: null,
        hits: [],
      },
    },
    facets: [],
  };
}

/** Nothing of a weak list: the crisis services when they were read, and the counts of a search with no text. */
export function shownNoMatch(
  list: Shown,
  decision: Decision,
  crisis: HybridSearchResult | undefined,
  counted: HybridSearchResult | undefined,
): Shown {
  const page = emptyPage(list.page);
  return {
    ...list,
    page: crisis ? { ...page, search: crisis.search } : page,
    groupedBy: crisis?.groupedBy,
    pins: list.pins && (crisis ? crisis.pins : []),
    crisisMore: undefined,
    noMatch: true,
    decision,
    counts: counted
      ? {
          total: countedTotal(counted),
          by_code: counted.needCounts ?? null,
        }
      : { total: 0, by_code: null },
    countsFailed:
      list.countsFailed ||
      (counted !== undefined &&
        (counted.needCountsFailed === true || isPartial(counted))),
    partial: list.partial || (crisis !== undefined && isPartial(crisis)),
  };
}
