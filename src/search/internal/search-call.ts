import type { HeadersDto } from '../../common/dto/headers.dto';
import type { ModelUrgencyLevel } from '../../common/urgency-codes';
import type { JudgeTops } from '../../v2/rules/weak-match';
import type { CrisisPins } from '../../v2/search/crisis-pins';
import type { SearchResourcesBodyDto } from '../dto/search-body.dto';
import type { SearchResourcesQueryDto } from '../dto/search-query.dto';
import type { BatchSeat } from '../tab-batch';
import type { AreaFilter } from './area/area-match';
import type { DecidedList } from './ranking/decided-list';
import type { Fusion } from './ranking/fusion-plan';
import type { ResultList } from './relevance-cutoff/fused-cut';

/**
 * One term of the boost list. `urgency` = the used urgency level, code
 * U-1..U-4, field `sune_urgency_weights`; the other tiers are needs, field
 * `sune_need_weights`.
 */
export type NeedScore = {
  code: string;
  tier: 'tier1' | 'tier2' | 'urgency';
  score: number;
  picked?: boolean;
};

/**
 * Opaque handle to the classify-independent part of a hybrid search, started
 * early by startEarlyRetrieval. Pass it back in `HybridSearchOptions.early`.
 */
export interface EarlyRetrieval {
  readonly stage: Promise<unknown>;
}

export type SearchWhere = {
  headers: HeadersDto;
  query: SearchResourcesQueryDto;
  body?: SearchResourcesBodyDto;
  /** An area search, as `SearchService` settled it. */
  area?: AreaFilter;
  /**
   * v2 only. Which list a text search with the cut returns: `best` or `all`,
   * each to its last page. Absent: `best`.
   */
  list?: ResultList;
  /**
   * v2 only. `service` asks for one hit per service. It takes effect only
   * together with a fused search.
   */
  groupBy?: 'service' | 'location';
  followersPerService?: number;
  /**
   * v2 only. Caller-sent need codes. They never filter. They label hits with
   * `matched_needs`, and a browse with them fuses.
   */
  selectedNeeds?: string[];
};

type Ranking = {
  needScores?: NeedScore[];
  /**
   * v2 only. The used urgency (U-1..U-4) and its score. Boosts services tagged
   * with that level. Ignored unless URGENCY_BOOST_ENABLED is true (any case, no spaces).
   */
  urgencyBoost?: { code: ModelUrgencyLevel; score: number };
  /**
   * v2 only. The content words of a text query (question rule v1). The keyword
   * list then also answers which org they name (`nameClaim`); under sort
   * relevance (or no sort) that org's services lead. Absent or empty: nothing
   * changes.
   */
  nameWords?: string[];
  /** v2 only. The same with the typed place, which `nameWords` leave out. The more specific name wins. */
  nameWordsWithPlace?: string[];
  /**
   * v2 only. The setting values of the eligibility groups the query named
   * (an empty list: named none). Present: services that serve only an unnamed
   * group lose vote in the taxonomy and need lists. Absent: no demote.
   */
  eligibility?: { values: string[]; unavailable?: boolean };
  /** v2 only. The weights of the lists. Absent: full text weight and the cut as requested. */
  fusion?: Fusion;
  /**
   * v2 only. An embedding the caller already started with startEmbedding for
   * this same query text. When present, the search awaits it instead
   * of embedding again. undefined result = lexical-only fallback.
   */
  queryVector?: Promise<number[] | undefined>;
};

type Counts = {
  /**
   * v2 only. Need codes to count: results per code, from a terms aggregation
   * on `sune_needs`, over the same filters as the results but without the
   * `needs=` filter. Every code is returned, 0 when the aggregation omits it.
   */
  countCodes?: string[];
  /**
   * v2 only. Also count the services of the same population tagged U-1 or U-2
   * (`sune_urgency_weights`, a rank_features field: matched with a
   * rank_feature clause, `exists` finds none), returned as `urgentCount`. The urgency question
   * reads it to see whether an answer can move the list.
   */
  countUrgent?: boolean;
  /**
   * v2 only. When true, a tenant index with no docs holding `sune_needs` makes
   * the need counts "not counted" (a global agg is added to the count request).
   * Absent or false: the count request is the one from before this option.
   */
  nullCountsWithoutNeedTags?: boolean;
};

type TabMembership = {
  /**
   * v2 only. Each inner list is one need area's picked codes. A
   * service must carry a code of every list (an AND over areas, an OR inside
   * one). Unlike `selectedNeeds` this filters.
   */
  memberNeeds: string[][];
  /**
   * v2 only, with `memberNeeds`. A tab keeps only the services of
   * its need list that carry a picked need at label weight, the rule behind
   * the green `matched_needs` mark. So a tab is as long as its need list.
   */
  memberStrong?: boolean;
};

type OpenTab = TabMembership &
  Pick<Ranking, 'needScores'> &
  Pick<SearchWhere, 'selectedNeeds'>;

type CallFields = {
  list: Ranking &
    Counts & {
      /** v2 only. Also read a pin for every located location of the kept set, in the same call. */
      withPins?: boolean;
      crisisPins?: CrisisPins;
      /**
       * v2 only. The handle from startEarlyRetrieval for these same options.
       * When present, searchHybrid reuses the work it started instead of starting
       * it again. Absent: nothing changes.
       */
      early?: EarlyRetrieval;
      /** v2 only. Shares the pinned-gate and other-location reads across the searches of one request. */
      batch?: BatchSeat;
    };
  tab: Ranking &
    TabMembership & {
      /** v2 only. A saved list was gone from the index: read no saved need list either. */
      decidesAgain?: boolean;
      /**
       * v2 only. The handle from startEarlyRetrieval for these same options.
       * When present, searchHybrid reuses the work it started instead of starting
       * it again. Absent: nothing changes.
       */
      early?: EarlyRetrieval;
      /** v2 only. Shares the pinned-gate and other-location reads across the searches of one request. */
      batch?: BatchSeat;
    };
  map: Ranking & {
    crisisPins?: CrisisPins;
    /** v2 only. The crisis services that a search with no results shows instead. */
    crisisPinsWhenEmpty?: CrisisPins;
    /** v2 only. The judge tops under which the search shows no results, unless crisis services lead. */
    emptyUnder?: JudgeTops;
    openTab?: OpenTab;
  };
  saved: Counts & {
    /** v2 only. A list decided before: show its cards and decide nothing. */
    decided: DecidedList;
    /** v2 only. Also read a pin for every located location of the kept set, in the same call. */
    withPins?: boolean;
    memberNeeds?: TabMembership['memberNeeds'];
  };
  crisis: Pick<Ranking, 'needScores' | 'eligibility'> & {
    crisisPins: CrisisPins;
    /** v2 only. Also read a pin for every located location of the kept set, in the same call. */
    withPins?: boolean;
  };
};

export type RankedSearch = SearchWhere &
  Ranking &
  Pick<CallFields['list'], 'crisisPins' | 'early'>;

type CallKind = keyof CallFields;
type AnyCallField = { [K in CallKind]: keyof CallFields[K] }[CallKind];

type CallOf<K extends CallKind> = SearchWhere &
  CallFields[K] & {
    [
      F in Exclude<AnyCallField, keyof CallFields[K] | keyof SearchWhere>
    ]?: never;
  };

export type ListCall = CallOf<'list'>;
export type TabCall = CallOf<'tab'>;
export type MapCall = CallOf<'map'>;
export type SavedCall = CallOf<'saved'>;
export type CrisisCall = CallOf<'crisis'>;
export type DecidingCall = ListCall | TabCall | CrisisCall;
export type HybridSearchOptions = DecidingCall | SavedCall;

export type EarlyCall = SearchWhere &
  Pick<Ranking, 'nameWords' | 'queryVector'> & {
    memberNeeds?: TabMembership['memberNeeds'];
  };

export const isSaved = (call: HybridSearchOptions): call is SavedCall =>
  call.decided !== undefined;
