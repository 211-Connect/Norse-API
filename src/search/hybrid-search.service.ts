import { createHash } from 'node:crypto';
import type { Span } from '@opentelemetry/api';
import {
  SEARCH_PINS_LIMIT,
  ResponsePin,
  toPinsRequest,
  toResponsePins,
} from './internal/search-pins';
import { noTextOrder } from './internal/list-order';
import { searchPastWindow } from './internal/search-past-window';
import { withSpan } from 'src/common/tracing/with-span';
import { EmbeddingSide, raceEmbeddings } from './internal/embedding-race';
import {
  Injectable,
  Logger,
  InternalServerErrorException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import {
  AggregationsStringTermsAggregate,
  QueryDslQueryContainer,
  QueryDslFunctionScoreContainer,
  SearchHit as EsHit,
  SearchRequest,
  Sort,
  SortCombinations,
} from '@elastic/elasticsearch/lib/api/types';
import { SearchResourcesQueryDto } from './dto/search-query.dto';
import { SearchResourcesBodyDto } from './dto/search-body.dto';
import { AreaFilter } from './internal/area/area-match';
import { HeadersDto } from '../common/dto/headers.dto';
import {
  SearchHit,
  SearchResponse,
  SearchSource,
} from './dto/search-response.dto';
import {
  HYBRID_SORT_FIELDS,
  organizationNameOf,
  SearchUtilsService,
} from './search-utils.service';
import { DEFAULT_V2_ANSWER_CACHE_TTL_MS } from 'src/v2/search/v2-answer-cache';
import { CUTOFFS, ELIGIBILITY_DEMOTE } from 'src/v2/rules/config';
import { tier1Of } from 'src/v2/rules/sune';
import {
  ELIGIBILITY_SOURCE_FIELDS,
  EligibilityFields,
  eligibilityWeights,
} from './internal/eligibility-demote';
import {
  DocumentFacts,
  DocumentFactsReads,
} from './internal/ranking/document-facts-reads';
import { type CrisisPins } from 'src/v2/search/crisis-pins';
import type { RankListName, RankTrace } from './internal/ranking/rank-trace';
import {
  CRISIS_FALLBACK_TAXONOMY_CODES,
  CRISIS_P_FIELD,
  CrisisPoolSettings,
  gradePool,
} from 'src/v2/search/crisis-pool';
import {
  NAME_SOURCE,
  NameClaim,
  NameHits,
  claimName,
  nameHit,
  nameTypoClauses,
  serviceLift,
  liftMatchingNeed,
} from './internal/name-match/name-match';
import { EmbeddingResponse, Aggregations } from './types';
import { TenantConfigService } from '../cms-config/tenant-config.service';
import type { FacetConfig } from '../cms-config/types';
import { PinnedResourcesMode } from '../cms-config/types/search-config-cache';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import {
  HYBRID_ALIAS_CHECK_LIMIT_MS,
  requestCacheLimitEnabled,
} from 'src/common/services/cache/request-cache-limit';
import { hybridDocumentsCountCacheKey } from './internal/cache-key/hybrid-documents-count-cache-key';
import {
  KIND_COUNT,
  orderByDistanceScore,
} from './internal/ranking/distance-score';
import { envFlag } from 'src/common/config/configuration';
import type { ReachGeometry } from './internal/area/area-match';
import {
  BatchSeat,
  CopiesReply,
  CopiesRequest,
  EsCopies,
  MAIN_PARTY,
  TabBatch,
  extraFilters,
  foldable,
} from './tab-batch';
import {
  lonLatOf,
  milesToOutlines,
  orderByRegion,
  orderByRegionHybrid,
  outlineCentre,
  orderByRegionDistance,
  REGION_PROXIMITY_WEIGHT,
} from './internal/area/region-distance';
import {
  FOLLOWER_MAX_METERS,
  FOLLOWERS_PER_GROUP_ADDRESS,
  FOLLOWERS_PER_GROUP_REGION,
  countFoldEntries,
  planFoldPage,
  PINS_PER_GROUP,
  pickShown,
  publicGroupKey,
  SERVICE_KEY_SOURCE,
  serviceKeyOf,
  toServiceItemWeights,
  toServiceList,
} from './internal/ranking/service-dedupe';
import {
  copiesOf,
  type DecidedList,
  decidedListFrom,
  foldInfoOf,
  groupIdOfDocs,
  keptLocationsOf,
  ListGoneError,
  type ListFacts,
  pageOf,
} from './internal/ranking/decided-list';
import { dropRepeatedLines } from './internal/ranking/line-dedupe';
import { shardPreference } from 'src/common/elasticsearch/shard-preference';
import {
  SearchIdentity,
  searchFingerprint,
} from './internal/search-fingerprint';
import { MetricsService } from 'src/metrics/metrics.service';
import { relevanceCutoffCacheKey } from './internal/cache-key/relevance-cutoff-cache-key';
import {
  bestPerService,
  CUT_TABLE,
  cutTo,
  JUDGE_ROWS,
  type ListScores,
  lowestShareKept,
  type ResultList,
  scoredHits,
  serviceScores,
} from './internal/relevance-cutoff/fused-cut';
import {
  docValueOf,
  docValuesOnly,
  documentFactsCacheKey,
  tagWeightsOf,
} from './internal/ranking/doc-value-rows';
import {
  countTermsPerService,
  type FacetValueReads,
  serviceFacetsRead,
} from './internal/service-facets';
import { RelevanceCutoffDto } from './dto/search-response.dto';
import {
  fuzzyFallbackFor,
  FUZZY_PREFIX_LENGTH,
  TYPO_GATE_MAX_DOCS,
  needsTypoClauses,
} from './internal/text-matching/fuzzy-match';
import { stripEnrichment } from './internal/enrichment-fields';
import { resolveHybridIndex as resolveTenantHybridIndex } from './internal/hybrid-index';
import {
  getOrSetComplete,
  isPartialElasticsearchResult,
  noteDegraded,
  readBesideList,
} from 'src/common/degraded/degraded-scope';
import {
  contentWords,
  idf,
  adjacentJoins,
  splitCandidates,
  WORD_RARITY_FIELDS,
  isSpellCandidate,
  pickCorrection,
  SPELL_COUNT_INDEX,
  SPELL_FIELDS,
  SPELL_MIN_WORD,
  SPELL_OWN_NAME_FIELDS,
} from './internal/text-matching/word-rarity';
import { assertQueryLength, describeQueryForLog } from './internal/query-log';
import { BoundedKeyRegistry } from './internal/cache-key/bounded-key-registry';
import { wordRarityCacheKey } from './internal/cache-key/word-rarity-cache-key';
import {
  reciprocalRankFusion,
  reciprocalRankFusionScored,
} from './internal/ranking/rank-fusion';
import {
  PINNED_GATE_MAX_HITS,
  foldPinsByService,
  PINNED_GATE_TIER_BOOST,
  CRISIS_PINNED_GATE_FRACTION,
  demoteFarPins,
  pinnedGateUsesQuery,
  selectGatedPinnedIds,
  v2RankingPinnedMode,
} from './internal/ranking/pinned-gate';
import { holdsAllWords } from './internal/text-matching/word-match';
import { normalizeQueryText } from './internal/query-text';
import { queryEmbeddingCacheKey } from './internal/cache-key/query-embedding-cache-key';
import { packEmbedding, unpackEmbedding } from './internal/embedding-codec';
import { SEARCH_SOURCE_EXCLUDES } from './internal/response-fields';

// An embedding of a text never changes, so it can live long in the cache.
const DEFAULT_EMBEDDING_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

// Vector weight mirrors the old kNN boost; tune to shift lexical vs semantic balance.
// After switching to Math.max(0, cosine) the effective range is ~0–0.4 vs the old
// ~1.0–1.4 (+1.0 floor), so this is raised from 50 to 100. Re-tune empirically after deploy.
const VECTOR_SCORE_WEIGHT = 100;
// Base boost for a matched predicted taxonomy code; multiplied by the code's
// prediction (kNN cosine) score and a small rank-decay factor.
const BASE_TAXONOMY_BOOST = 50;
// Taxonomy boosts are a flat constant, but the BM25 they compete with is not:
// the recall clause sums weak token matches across ~15 fields, so a long
// natural-language query inflates lexical scores into the hundreds (Q7, 15
// tokens: lexical top ~450, taxonomy boost ~55 — invisible) while short
// queries keep the balance the boosts were tuned on. Scale the taxonomy boost
// by query length: 1–3 tokens keep the ×1 baseline, then one unit per ~3
// tokens, capped at 5. Measured sweep (2026-09-24, tenant-wide): at ×3–×5 a
// 15-token query's top-5 goes fully on-topic; 1–3-token queries are untouched
// by construction, and exact-name matching still dominates at ≤×5 (see the
// length-scale spec tests).
const TAXONOMY_BOOST_TOKENS_PER_UNIT = 3;
const TAXONOMY_BOOST_MAX_SCALE = 5;
// Additive weight of the proximity signal in the hybrid score. Tuned to 25 (see ISS-1367).
const GEO_GAUSS_WEIGHT = 25;
const GEO_DEFAULT_SCALE_MI = 5;
// v2 only. A service with no map point (a virtual service, a hotline) scores
// as if it sat this many scales from the search point (1 = at the scale:
// 5 mi by default, else `distance`), so it ranks near the top but below
// services close by. Chosen from a sweep of real wa211 queries on 2026-11-18
// against fixed 3, 5, 10 and 15 miles (see docs/location-search.md).
export const VIRTUAL_DISTANCE_IN_SCALES = 1;
// Need boost (ISS-2745). Start values from the 2026-11-11 boost test: each need
// clause adds FRACTION x the top base score x the need score (K = fraction x top
// base score). The gates (0.97 for tier 2, 0.8 for tier 1) are owned by the v2 rules config. Tier 1 needs boost at a smaller factor.
const NEED_BOOST_FRACTION = 0.1;
const NEED_BOOST_TIER1_FACTOR = 0.5;
// Urgency boost (ISS-2867): a used urgency lifts like one tier 2 need.
const URGENCY_BOOST_FACTOR = 0.1;

/**
 * The one check for a boostable urgency (David, PR #364): code U-1..U-4 and a
 * finite score above 0. U-0 comes only from the emergency check and has no
 * service weights. `urgencyBoostOf` (v2-search.service.ts) and the boost
 * builder in `searchHybrid` both call it.
 */
export function isBoostableUrgency(
  code: string,
  score: number,
): code is 'U-1' | 'U-2' | 'U-3' | 'U-4' {
  return /^U-[1-4]$/.test(code) && Number.isFinite(score) && score > 0;
}

/**
 * The distance score a service with no map point gets in v2: the gauss value
 * of a service VIRTUAL_DISTANCE_IN_SCALES scales away, 25 x 0.5^(k^2). With
 * k = 1 it is 12.5 at every scale.
 */
export function virtualDistanceWeight(): number {
  return GEO_GAUSS_WEIGHT * Math.pow(0.5, VIRTUAL_DISTANCE_IN_SCALES ** 2);
}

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

/** The weights group a boost term reads. The one place that maps tier to field. */
const boostGroupOf = (n: NeedScore) =>
  n.tier === 'urgency' ? 'sune_urgency_weights' : 'sune_need_weights';
const boostFeatureField = (n: NeedScore): string =>
  `${boostGroupOf(n)}.${n.code}`;
type NeedTagSource =
  | {
      sune_need_weights?: Record<string, unknown>;
      sune_urgency_weights?: Record<string, unknown>;
    }
  | undefined;

const needTagBandOf = (weight: unknown): number => {
  if (typeof weight !== 'number') return 0;
  if (weight >= CUTOFFS.needTags.label) return 1;
  if (weight >= CUTOFFS.needTags.vote) return CUTOFFS.needTags.midVoteFactor;
  return 0;
};

export const hasLabelWeight = (
  source: NeedTagSource,
  terms: NeedScore[],
): boolean =>
  terms.some((term) => {
    const weight = source?.[boostGroupOf(term)]?.[term.code];
    return (
      term.tier !== 'urgency' &&
      typeof weight === 'number' &&
      weight >= CUTOFFS.needTags.label
    );
  });

/** The needs that give a need mark: the kinds of help when one is clear, else the areas. */
export const markNeedsOf = (terms: NeedScore[]): NeedScore[] => {
  const kinds = terms.filter((term) => term.tier === 'tier2');
  return kinds.length > 0
    ? kinds
    : terms.filter((term) => term.tier === 'tier1');
};

const followerCapOf = (options: HybridSearchOptions): number =>
  Math.min(
    options.followersPerService ?? Number.POSITIVE_INFINITY,
    options.area?.regionIds.length
      ? FOLLOWERS_PER_GROUP_REGION
      : FOLLOWERS_PER_GROUP_ADDRESS,
  );

const withoutPins = ({
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  pins: _pins,
  ...claim
}: NameClaim): Omit<NameClaim, 'pins'> => claim;

const inOrderOf = <T extends { _id?: string }>(
  ids: string[] | undefined,
  hits: T[],
): T[] => {
  if (!ids) return hits;
  const byId = new Map(hits.map((hit) => [hit._id, hit]));
  return ids.flatMap((id) => byId.get(id) ?? []);
};

const topNeedAreaOf = (code: string): string =>
  code.split('-').slice(0, 2).join('-');

/**
 * True when each need area of a tab holds a tag at label weight, so an
 * all-needs service serves every area, not only one. An area with no term
 * cannot be judged and is skipped; no area left: any area is enough.
 */
export const hasLabelWeightInEachArea = (
  source: NeedTagSource,
  terms: NeedScore[],
  areas: string[][],
): boolean => {
  const termsByArea = areas
    .map((codes) => {
      const area = new Set(codes.map(topNeedAreaOf));
      return terms.filter((term) => area.has(topNeedAreaOf(term.code)));
    })
    .filter((areaTerms) => areaTerms.length > 0);
  return termsByArea.length === 0
    ? hasLabelWeight(source, terms)
    : termsByArea.every((areaTerms) => hasLabelWeight(source, areaTerms));
};

const PICK_WEIGHT = 4;
const termWeight = (term: NeedScore): number =>
  term.picked ? PICK_WEIGHT : term.score;
const needListWeightOf = (terms: NeedScore[]): number =>
  terms.some((term) => term.picked) ? PICK_WEIGHT : 1;

export function needTagMultiplier(
  source: NeedTagSource,
  terms: NeedScore[],
): number {
  const listWeight = needListWeightOf(terms);
  let best = 0;
  for (const term of terms) {
    const weight = source?.[boostGroupOf(term)]?.[term.code];
    const value =
      term.tier === 'urgency'
        ? typeof weight === 'number' && weight > 0
          ? 1
          : 0
        : needTagBandOf(weight);
    const vote = (value * termWeight(term)) / listWeight;
    if (vote > best) best = vote;
  }
  return best;
}

export function nameLiftNeedsOf(clear: NeedScore[]): NeedScore[] {
  const parents = clear.flatMap((n) => {
    const parent = n.tier === 'tier2' ? tier1Of(n.code) : null;
    return parent && !clear.some((c) => c.code === parent)
      ? [{ code: parent, tier: 'tier1' as const, score: n.score }]
      : [];
  });
  return [...clear, ...parents];
}

export function serviceKeepsNameLift(
  needWeights: Record<string, unknown> | undefined,
  liftNeeds: NeedScore[],
): boolean {
  if (!needWeights || Object.keys(needWeights).length === 0) return true;
  return needTagMultiplier({ sune_need_weights: needWeights }, liftNeeds) > 0;
}

export const needBoostGateOf = (tier: NeedScore['tier']): number =>
  tier === 'tier1' ? CUTOFFS.needs.tier1Use : CUTOFFS.needs.use;
const boostFactor = (n: NeedScore): number =>
  n.tier === 'tier1'
    ? NEED_BOOST_TIER1_FACTOR
    : n.tier === 'urgency'
      ? URGENCY_BOOST_FACTOR
      : 1;
export type RankingVersion = 'v1' | 'v2';

/**
 * The one match rule: a service carries a sent need when `sune_needs` holds
 * that exact code. Builds `m`, the sent codes the service carries, in sent
 * order. Missing field (index not tagged yet) = none. The `matched_needs`
 * script field starts with this text.
 */
const NEED_MATCH_PAINLESS =
  'def m = new ArrayList(); ' +
  "if (doc.containsKey('sune_needs')) { def have = doc['sune_needs']; " +
  'for (def c : params.codes) { if (have.contains(c)) { m.add(c); } } }';

const NEED_LABEL_PAINLESS =
  NEED_MATCH_PAINLESS +
  " def w = params['_source']['sune_need_weights']; def r = new ArrayList(); " +
  'if (w != null) { for (def c : m) { def v = w.get(c); ' +
  'if (v instanceof Number && ((Number) v).doubleValue() >= params.labelMin) { r.add(c); } } }';

/** Painless: the sent codes this service carries with a tag weight from `params.labelMin`, in sent order. */
export const MATCHED_NEEDS_SCRIPT = NEED_LABEL_PAINLESS + ' return r;';

/** Script field: reads `_source` weights, returns no tag and does not change scores. */
export function buildMatchedNeedsField(codes: string[]) {
  return {
    script: {
      source: MATCHED_NEEDS_SCRIPT,
      params: { codes, labelMin: CUTOFFS.needTags.label },
    },
  };
}

/** A service is a member of a need area when `sune_needs` holds one of the area's sent codes (the `matched_needs` rule, without its tag-weight floor). */
export function needMemberFilter(picks: string[]): QueryDslQueryContainer {
  return { terms: { sune_needs: [...new Set(picks)] } };
}

const ordersByFusion = (
  sort: SearchResourcesQueryDto['sort'],
  coords: number[] | undefined,
): boolean =>
  (sort ?? 'relevance') === 'relevance' ||
  (sort === 'distance' && coords?.length !== 2);

export type HybridSearchResult = SearchResponse & {
  /** Present only when counts were asked for and the count succeeded. */
  needCounts?: Record<string, number>;
  /** v2 only, internal. Present only when `countUrgent` was asked and the count succeeded. */
  urgentCount?: number;
  /**
   * Question rule v1 only, internal: the count read failed or was cut short.
   * Absent for a tenant with no need tags (not a failure).
   */
  needCountsFailed?: true;
  /** v2 only, internal (never sent to callers). Present, and false, only when Elasticsearch sent a hits.total that cannot be read; hits.total.value is then 0. */
  totalCounted?: false;
  /** v2 only, internal (never sent to callers). Present only when hits.total counts folded entries; the service count that need counts compare against. */
  serviceTotal?: number;
  /**
   * v2 only: raw top scores of the RRF keyword and vector lists, the
   * weak-match judges (ISS-2796). Absent when the fused path did not run.
   * The v1 /search never fuses, so it never gets this field.
   */
  judges?: Judges;
  /** v2 only: whether the kept result set has a service near the search point; absent when the distance read did not run. */
  nearby?: 'some' | 'none';
  /**
   * v2 only, internal (never sent to callers). Present only with `nameWords`
   * and a fused order: the org the keyword list names.
   */
  nameClaim?: NameClaim;
  crisisPinned?: string[];
  /** v2 only: the crisis lines after the pins, for "Show more crisis lines". Never pinned. */
  crisisMore?: CrisisMoreHit[];
  crisisPinsFailed?: true;
  /** v2 only, internal. Present when `memberStrong` was asked and the need list was missing or partial. */
  needListFailed?: true;
  /** v2 only. Present only when asked with `withPins`. */
  pins?: ResponsePin[];
  /** v2 only, internal. The pins were asked for and the read failed. */
  pinsFailed?: true;
  /** v2 only, internal. Present when the hits are one per service. */
  groupedBy?: 'service';
  /** v2 only. The list the scores decided; absent when another rule did. */
  list?: ResultList;
  /** v2 only, internal. The list this search decided; absent when it showed a saved one. */
  decided?: DecidedList;
};

/**
 * `some` when one id of the kept set is under `edgeMiles` from the search
 * point, else `none`. An id with no map point or no distance read is not near.
 */
export function nearbyOf(
  ids: readonly string[],
  meters: ReadonlyMap<string, number>,
  edgeMiles: number,
): 'some' | 'none' {
  const edge = edgeMiles * METERS_PER_MILE;
  return ids.some((id) => {
    const m = meters.get(id);
    return m !== undefined && m < edge;
  })
    ? 'some'
    : 'none';
}

/** Raw top `_score` of the RRF keyword list and of the RRF vector list; 0 when a list has no hit. */
export type Judges = { keyword_top: number; vector_top: number };

export type FusionPlan = {
  textWeight: number;
  /** The fusion weight of the vector and taxonomy lists; default: textWeight. */
  meaningWeight?: number;
  /** The need list's fusion weight; default: the pick-aware weight of the need scores. */
  needWeight?: number;
  /** The name-lift list's fusion weight; default: RRF_SERVICE_NAME_LIST_WEIGHT x textWeight. */
  nameLiftWeight?: number;
  /** Equal need scores take equal ranks in the need list. */
  tieAwareNeeds?: boolean;
  cut: 'always' | 'never';
};

type RankedList = {
  ids: string[];
  top: number;
  scores: ReadonlyMap<string, number>;
  complete: boolean;
  floor: number;
  partial: boolean;
  /** Only with a `_source`: the hits for the name match. */
  names?: NameHits;
  itemWeights?: Map<string, number>;
  keys?: Map<string, string>;
  /** List searches only: what no doc value holds. */
  facts?: Map<string, DocumentFacts>;
  /** Need lists only: the hits that carry a picked need at label weight (the `matched_needs` rule). */
  strong?: string[];
  /** Need lists of a list search only: the hits that get the need mark. */
  labelled?: string[];
  /** List searches only: the names of each hit. */
  rows?: Map<string, JudgeRow>;
};

type HitWithFacts<T> = T & { _id: string; facts: DocumentFacts };

const keysOf = (
  facts: ReadonlyMap<string, DocumentFacts> = new Map(),
): Map<string, string> => new Map([...facts].map(([id, { key }]) => [id, key]));

const namesOf = (lists: RankedList[], ids: string[]): string[] => [
  ...new Set(
    ids.flatMap(
      (id) =>
        lists.find(({ rows }) => rows?.has(id))?.rows!.get(id)?.service ?? [],
    ),
  ),
];

type CutInput = {
  closeness: ListScores;
  taxonomy: RankedList | undefined;
  keyword: RankedList | undefined;
  need: RankedList | undefined;
  held: string[];
};

type JudgeRow = { service?: string; org?: string; orgId?: string };

/** What the cut of one list decided. The need lists of a request read it too. */
export type ListCut = {
  list: ResultList;
  keys: ReadonlySet<string>;
  /** The services of Best. They open All, in the order of Best. */
  best: ReadonlySet<string>;
  examined: number;
};

export type PinnedGate = {
  ids: string[];
  outlineMeters?: Map<string, number>;
};

export type GateArgs = {
  keysOut: Map<string, string>;
  fraction?: number;
  index: string;
  preference: string;
  queryStr: string;
  queryVector: number[] | undefined;
  predicted: PredictedTaxonomy[];
  filters: QueryDslQueryContainer[];
  wordRarity: WordRarity;
  keyword: boolean;
  coords: number[] | undefined;
  distance: number;
  v2: boolean;
  outlines?: ReachGeometry[];
};

type ServiceCopies = {
  docs: string[];
  meters: Map<string, number>;
  nearestWithPoint?: string;
  nearestMeters?: number;
  nearestToOutline?: string;
  nearestOutlineMiles?: number;
};

type FollowerRead = {
  ids: Set<string>;
  settled: Promise<
    { docs: Map<string, EsHit<SearchSource>> } | { error: unknown }
  >;
};

export type DedupeInfo = {
  alsoAtByKey: Map<string, number>;
  keyOfDoc: Map<string, string>;
  copiesByKey: Map<string, string[]>;
  followersByKey: Map<string, string[]>;
  takeByKey?: Map<string, number>;
  windowLeaders?: string[];
  foldTotal?: number;
  degraded: boolean;
  /** The public id of the service that a key of this fold stands for. */
  publicKey: (key: string) => string;
};

/** A dedupe as the ranked lists give it: its keys are raw service keys. */
type RankedDedupe = Omit<DedupeInfo, 'publicKey'>;

/** What the request fixes before anything is read about its text. */
type ListScope = {
  index: string;
  preference: string;
  lang: string;
  v2: boolean;
  tenantFacets: FacetConfig[];
  facetGroups: Record<string, QueryDslQueryContainer[]>;
  filters: QueryDslQueryContainer[];
  sort: SearchResourcesQueryDto['sort'];
  coords: number[] | undefined;
  orderedByFusion: boolean;
  rankingPinnedMode: PinnedResourcesMode;
};

type BrowseOrder = { query: QueryDslQueryContainer; sort: Sort };

const IN_RESULTS = 'in_results';

type CrisisMoreRead = { ids: string[]; listedIds: string[] };

export type CrisisMoreHit = SearchHit & { in_results: boolean };

/** What `runHybrid` and `buildPinsRequest` read of a search before it runs. */
type PreparedSearch = {
  request: SearchRequest;
  countRequest?: SearchRequest;
  facetRequest?: SearchRequest;
  countFacets?: NonNullable<
    ReturnType<HybridSearchService['serviceFacetsOf']>
  >['count'];
  listPage?: { ids: string[]; total: number };
  serviceTotal?: number;
  list?: ResultList;
  tenantFacets: FacetConfig[];
  cutoff?: RelevanceCutoffDto;
  lang: string;
  fused: boolean;
  fusedOrder: boolean;
  judges?: Judges;
  nearby?: 'some' | 'none';
  nameClaim?: NameClaim;
  crisisPinned?: string[];
  crisisMore?: CrisisMoreRead;
  crisisPinsFailed?: true;
  needListFailed?: true;
  dedupeInfo?: DedupeInfo;
  groupKeyOfDoc?: Map<string, string>;
  pinsRequest?: SearchRequest;
  pinsGroupKeyOfDoc?: Map<string, string>;
  decided?: DecidedList;
};

export type HybridSearchOptions = {
  rankTrace?: RankTrace;
  headers: HeadersDto;
  query: SearchResourcesQueryDto;
  body?: SearchResourcesBodyDto;
  /**
   * v2 only. `service` asks for one hit per service. It takes effect only
   * together with a fused search.
   */
  groupBy?: 'service' | 'location';
  followersPerService?: number;
  /** v2 only. Also read a pin for every located location of the kept set, in the same call. */
  withPins?: boolean;
  /**
   * v2 only. Which list a text search with the cut returns: `best` or `all`,
   * each to its last page. Absent: `best`.
   */
  list?: ResultList;
  /** v2 pins of a need tab only: the needs of the whole list, which decide its services. */
  listNeeds?: Pick<HybridSearchOptions, 'needScores' | 'selectedNeeds'>;
  /** v2 only. A list decided before: show its cards and decide nothing. */
  decided?: DecidedList;
  /** v2 only. A saved list was gone from the index: read no saved need list either. */
  decidesAgain?: boolean;
  /** v2 pins only. True for a search that shows no results. */
  showsNothing?: (judges: Judges | undefined, crisisPinned: boolean) => boolean;
  /** v2 pins only. The crisis services that a search with no results shows instead. */
  crisisPinsWhenEmpty?: CrisisPins;
  needScores?: NeedScore[];
  crisisPins?: CrisisPins;
  /**
   * v2 only. The used urgency (U-1..U-4) and its score. Boosts services tagged
   * with that level. Ignored unless URGENCY_BOOST_ENABLED is true (any case, no spaces).
   */
  urgencyBoost?: { code: 'U-1' | 'U-2' | 'U-3' | 'U-4'; score: number };
  /**
   * v2 only. Caller-sent need codes. They never filter. They label hits with
   * `matched_needs`, and a browse with them fuses.
   */
  selectedNeeds?: string[];
  /**
   * v2 need tabs only. Each inner list is one need area's picked codes. A
   * service must carry a code of every list (an AND over areas, an OR inside
   * one). Unlike `selectedNeeds` this filters.
   */
  memberNeeds?: string[][];
  /**
   * v2 need tabs only, with `memberNeeds`. A tab keeps only the services of
   * its need list that carry a picked need at label weight, the rule behind
   * the green `matched_needs` mark. So a tab is as long as its need list.
   */
  memberStrong?: boolean;
  /** v2 need tabs only. Shares the pinned-gate and copies reads across the searches of one request. */
  batch?: BatchSeat;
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
  /**
   * v2 only. Called once with the judges, before the lists fuse. Absent: full
   * text weight and the cut as requested.
   */
  fusionPlanFor?: (
    judges: Judges | undefined,
    crisisPinned: boolean,
  ) => FusionPlan;
  /**
   * Internal switch, not a DTO field and not a query parameter. Set only by
   * the future /v2/search; today's /search never sets it, so it always runs
   * v1 (flat name edge match, approximate taxonomy knn).
   */
  rankingVersion?: RankingVersion;
  /**
   * v2 only. An embedding the caller already started with startEmbedding for
   * this same query text. When present, prepareHybridSearch awaits it instead
   * of embedding again. undefined result = lexical-only fallback.
   */
  queryVector?: Promise<number[] | undefined>;
  /** An area search, as `SearchService` settled it. */
  area?: AreaFilter;
  /**
   * v2 only. The handle from startEarlyRetrieval for these same options.
   * When present, searchHybrid reuses the work it started instead of starting
   * it again. Absent: nothing changes.
   */
  early?: EarlyRetrieval;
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
};

/**
 * Opaque handle to the classify-independent part of a hybrid search, started
 * early by startEarlyRetrieval. Pass it back in `HybridSearchOptions.early`.
 */
export interface EarlyRetrieval {
  readonly stage: Promise<unknown>;
}

/**
 * What the early stage already knows that the typed town needs: tenant
 * document counts per content word.
 */
export interface EarlyTownSignals {
  wordDocs: Record<string, number> | null;
}

/**
 * The ranked lists stage 1 starts before classify. `undefined` in a promise
 * means the request is not sent: no lexical clauses, no taxonomy clauses, or
 * (vector) no query vector, which counts as a failed vector list.
 */
export interface EarlyLists {
  keyword: Promise<RankedList | undefined>;
  vector: Promise<RankedList | undefined>;
  taxonomy: Promise<RankedList | undefined>;
}

// Name our TEI server knows the model by. Same model as EMBEDDING_MODEL, which
// holds the remote provider's spelling; TEI warns on any other spelling.
const EMBEDDING_LOCAL_MODEL = 'BAAI/bge-m3';
const EMBEDDING_TIMEOUT_MS = 10_000;

// When a tenant sets `pinned_resources_mode` to `boost`, pinned/priority stop
// being hard sort tiers and become small score contributions instead (so a
// large pinned pool no longer floods the first pages). Tune these like the
// other weights.
const PINNED_SCORE_BOOST = 5;
const PRIORITY_SCORE_WEIGHT = 1;

/**
 * Reciprocal rank fusion (ISS-2766). `RRF_K` is the usual damping constant.
 * `RRF_LIST_SIZE` is the depth of each ranked list and of the fused order.
 * 100 is also the Elasticsearch `pinned` query limit on ids.
 */
const RRF_K = 60;
const MATCHING_IDS_CHUNK = 5000;
const RRF_LIST_SIZE = 100;
const CRISIS_CANDIDATE_FACTOR = 3;

// Weight of the cosine tie-break inside the taxonomy list (taxonomy scores are 25+).
const RRF_TAXONOMY_TIE_BREAK = 0.001;
// Weight of the need list in the fusion. Not measured: IL211 had 0 need-tagged
// services on 2026-11-16.
const RRF_SERVICE_NAME_LIST_WEIGHT = 2;
const SERVICE_NAME_FIELD = 'service.name.raw';
const ORG_NAME_FIELD = 'organization.name.raw';
const ORG_ID_FIELD = 'organization.id';
const JUDGE_ROW_FIELDS = [SERVICE_NAME_FIELD, ORG_NAME_FIELD, ORG_ID_FIELD];
const DOCUMENT_FACTS_TTL_MS = 24 * 60 * 60 * 1000;
const NEED_LIST_SOURCE = {
  includes: ['sune_need_weights', 'sune_urgency_weights'],
};
// RRF weight of the near-you (proximity) list. Low on purpose: it restores
// locality without hiding a strong match that is far away (ISS-2796).
const RRF_PROXIMITY_RELEVANCE_WEIGHT = 0.5;
const NEARBY_EDGE_MILES = 25;
const METERS_PER_MILE = 1609.344;
// Any sort value at or above this means the doc has no `location.point`.
const NO_POINT_METERS = 1e12;
const KIND_LOCATIONS = 100;
const KIND_LOCATIONS_MANY_SITES = 1000;

const hasNoPoint = (sortValue: unknown): boolean =>
  sortValue === 'Infinity' ||
  (typeof sortValue === 'number' && sortValue >= NO_POINT_METERS);
const SERVICE_COPIES_LIMIT = 1000;
const NAMED_COPIES_LIMIT = 10_000;

const BM25_NAME_BOOST = 15;
const BM25_SERVICE_NAME_BOOST = 10;
const BM25_ORG_NAME_BOOST = 6;
// use_references are curated taxonomy aliases (e.g. "Girl Scouts", "Scouts",
// "Scouting" for Scouting Programs). A match there is an intent signal, but at 12
// it outweighed name and description hits badly enough to return a pet service as
// the best match for "prescription assistance" (EXP-019 traced the contamination
// to this clause alone; EXP-021 swept 12/6/3/0).
//
// 6 removes that result with nothing else degraded. Re-measured 2026-09-22 on two
// tenants with cutoff off: alias-benefit queries 0/6 changed on both; top-1 churn
// 2/20 Santa Cruz (the fixed query plus "transportation", which moved between two
// transportation services) and 1/20 Nebraska ("free dental care", which improved
// from a general clinic to a dental one). Membership totals unchanged, as expected
// for a ranking-only change. Only at 0 does an alias query break ("food stamps").
//
// Note it removes a wrong answer without producing a right one: Santa Cruz has no
// prescription-assistance resource, so that query still returns something unrelated,
// just not absurdly so. Nebraska, which does have one, was unaffected at either
// setting — where a correct answer exists this clause was not what surfaced it.
const BM25_TAXONOMY_USE_REF_BOOST = 6;

const TAXONOMY_K = 10;
const TAXONOMY_NUM_CANDIDATES = 500;

/**
 * Keep everything scoring at least this fraction of the top score.
 *
 * Lax on purpose. At 0.5 the cut landed inside the unscoped top 20 on 30 of 37
 * queries — it was removing results a labeller called relevant. At 0.2 that is
 * 4 of 30, and 19 of 20 query/tenant pairs return the unscoped top 20 complete.
 * The cut's job is to remove the tail that only matched on one weak signal, not
 * to second-guess the ranking.
 */
const CUTOFF_FRACTION_OF_MAX = 0.2;

/**
 * Smallest result set worth cutting down to.
 *
 * Denominated in services, not documents. The index is service-at-location, so
 * one service with N locations is N documents scoring near-identically and
 * ranking adjacently — every flat run in a real score sequence is exactly one
 * service. A floor of 5 documents was a floor of 2 choices on Santa Cruz
 * `substance abuse treatment`.
 */
const CUTOFF_MIN_KEEP_SERVICES = 5;

/**
 * Largest cut we will enumerate into an `ids` filter.
 *
 * The cut point is located with a `min_score` count rather than by walking a
 * candidate window, so it is not limited to the first 300 results
 * and routinely finds cuts beyond them — on Nebraska 211 the 0.2 threshold
 * survives at 388 documents of 27,452, which the window could never see. What
 * still has to be bounded is the id list handed to the main query, so beyond
 * this the response says `cut_too_large` rather than trimming partially.
 */
const MAX_ENUMERATED_CUT = 1000;

/**
 * The cut must never remove the probe's own top-N documents. Measured on the
 * 28-pair matrix (e2e/out/CUTOFF_IMPROVEMENTS.md rev 4): the 0.2 threshold
 * exceeded the probe's 20th score on exactly the three pairs where the cutoff
 * removed intended top-20 results (Washington/Iowa Q3, Santa Cruz Q4), and on
 * no other pair. Clamping the threshold to this score fixed all three with
 * kept sets of 20 documents — smaller than any rescue fraction.
 */
const CUTOFF_TOP_DOCS_FLOOR = 20;

/**
 * When the base fraction leaves more survivors than MAX_ENUMERATED_CUT, try
 * these fractions in order and apply the first that enumerates. Measured on
 * the eight `cut_too_large` pairs: each rung keeps recall@20 = 20/20, and
 * 0.5 enumerates on all eight. This is not a knee detector — no ≥30% drop
 * exists in the class (largest single-rank drop in ranks [50,1000] is
 * −1.5%…−23.0%); the rungs are fixed, explainable fractions ("within 2–5× of
 * the best match"), and the count only gates enumeration. If none fit,
 * decline with `cut_too_large` as today. Do not extend past 0.5 without
 * re-measuring recall@20 on the matrix.
 */
const CUTOFF_FRACTION_LADDER = [0.25, 0.3, 0.4, 0.5] as const;

/**
 * Size of the need-tagged head the v2 probe sends next to its base head. It
 * lists the highest-scoring documents that carry at least one active need
 * weight, so the probe can compute the boosted top-21 itself instead of
 * waiting for a separate own-top-score call. A tagged document ranked past
 * this window cannot enter the computed top 21 (a bounded approximation; the
 * window is far larger than the 21 ranks the cut reads).
 */
const CUTOFF_TAGGED_HEAD_SIZE = 100;

/**
 * Elasticsearch stores a rank_feature value with about 9 significant bits, so
 * the real boost can differ from the exact one by up to 2^-8 of itself. The
 * computed boosted score uses this as a lower bound: the clamp guarantees the
 * top 20 survive only if the computed 21st score never exceeds the real one.
 */
const RANK_FEATURE_PRECISION_LOSS = 2 ** -8;

/**
 * Window used only to satisfy the distinct-service floor when a threshold cut
 * lands on too few services. Small, and fetched only in that case.
 */
const SERVICE_FLOOR_WINDOW = 200;

/**
 * A cut has to actually reduce the set to be worth calling a cut.
 *
 * Found by running it: `asdfqwerzxcv` on Santa Cruz kept 567 of 568 — one
 * document above the threshold, reported as `applied: true` with a
 * `cutoff_score`, which reads as a considered decision and is nothing of the
 * sort. Anything retaining more than this fraction of the matched set is a flat
 * distribution with a rounding error on the end, and the honest answer is that
 * there was no elbow.
 */
const MIN_CUT_REDUCTION = 0.9;

/**
 * How long a probe decision is reused, in ms.
 *
 * The cache exists for one narrow reason — pages 2..n of a single search must
 * see the same kept set — so it only has to outlive a user paging through
 * results, not an hour of traffic. `RequestCacheService`'s one-hour default is
 * far longer than that, and the extra window is all downside: the readers
 * reindex blue/green, and a reindex inside the TTL changes scores and can
 * delete documents, leaving `relevance_cutoff.kept` reporting a number the main
 * query no longer returns. A full publish also gives every document a new
 * `_id`, so the ids filter then finds nothing; an incremental one keeps them
 * (`{tenant}:{sal}:{lang}`).
 */
const CUTOFF_PROBE_TTL_MS = 5 * 60 * 1000;

// Word rarity moves slowly (corpus-wide document counts), so a day is fresh enough.
const WORD_RARITY_TTL_MS = 24 * 60 * 60 * 1000;
export const NEED_LIST_TTL_MS = DEFAULT_V2_ANSWER_CACHE_TTL_MS;

type StoredNeedList = {
  ids: string[];
  top: number;
  scores: [string, number][];
  complete: boolean;
  floor: number;
  itemWeights: [string, number][];
  keys?: [string, string][];
  strong: string[];
  labelled?: string[];
  rows?: [string, JudgeRow][];
  facts?: [string, DocumentFacts][];
};

export const packNeedList = (list: RankedList): StoredNeedList => ({
  ids: list.ids,
  top: list.top,
  scores: [...list.scores],
  complete: list.complete,
  floor: list.floor,
  itemWeights: [...(list.itemWeights ?? [])],
  ...(list.keys && { keys: [...list.keys] }),
  strong: [...(list.strong ?? [])],
  ...(list.labelled && { labelled: list.labelled }),
  ...(list.rows && { rows: [...list.rows] }),
  ...(list.facts && { facts: [...list.facts] }),
});

export const unpackNeedList = (stored: unknown): RankedList | undefined => {
  const list = stored as Partial<StoredNeedList> | null | undefined;
  if (
    !Array.isArray(list?.ids) ||
    !Array.isArray(list.scores) ||
    !Array.isArray(list.itemWeights) ||
    !Array.isArray(list.strong) ||
    typeof list.top !== 'number' ||
    typeof list.floor !== 'number' ||
    typeof list.complete !== 'boolean'
  ) {
    return undefined;
  }
  return {
    ids: list.ids,
    top: list.top,
    scores: new Map(list.scores),
    complete: list.complete,
    floor: list.floor,
    partial: false,
    itemWeights: new Map(list.itemWeights),
    strong: list.strong,
    ...(list.keys && { keys: new Map(list.keys) }),
    ...(list.labelled && { labelled: list.labelled }),
    ...(list.rows && { rows: new Map(list.rows) }),
    ...(list.facts && { facts: new Map(list.facts) }),
  };
};

export const needListCacheKey = (
  index: string,
  query: QueryDslQueryContainer,
  dedupe: boolean,
  needTerms: NeedScore[],
  strongAreas: string[][] = [],
  listSize: number = RRF_LIST_SIZE,
): string =>
  `needlist:v4:${createHash('sha256')
    .update(
      JSON.stringify([
        index,
        listSize,
        dedupe,
        query,
        strongAreas,
        needTerms.map(({ code, tier, picked, score }) => [
          code,
          tier,
          !!picked,
          picked ? null : score,
        ]),
        CUTOFFS.needTags,
      ]),
    )
    .digest('hex')}`;

/** The ids a tab keeps. A need list that is missing or partial keeps none: the tab is empty, never every member. */
export const strongIdsOf = (list: RankedList | undefined): string[] =>
  list && !list.partial && list.strong ? list.strong : [];

// At most this many per-word rarity entries per process; the oldest go first.
export const MAX_WORD_RARITY_CACHE_ENTRIES = 20000;

/**
 * `words`: idf weight per query content word. `splits`: run-together words
 * the index itself says are usually written as two words ("foodbank" ->
 * "food bank"), with the idf of the split phrase. `null` = unknown, keep the
 * flat name match. `{ words: {}, splits: [] }` = no content words, the name
 * edge tier adds nothing.
 */
type WordRarity = {
  words: Record<string, number>;
  splits: { word: string; phrase: string; idf: number }[];
  /**
   * Whether the keyword list carries the two typo clauses. False only when
   * every content word has more than TYPO_GATE_MAX_DOCS matching documents.
   */
  typoClauses: boolean;
  /** Content words with 0 documents (general recall fields). */
  unknown: string[];
  /** Tenant documents per content word. */
  docs: Record<string, number>;
  /** Rare words that the index spells another way. */
  corrections?: Record<string, string>;
} | null;

const eligibilityContentWordsClause = (
  queryStr: string,
  wordRarity: WordRarity,
): QueryDslQueryContainer => ({
  match: {
    'service.eligibility': {
      query: wordRarity ? Object.keys(wordRarity.words).join(' ') : queryStr,
      minimum_should_match: '2<75%',
    },
  },
});

/** What one word contributes: its idf and its best split, if any. Cached per word. */
type WordRarityEntry = {
  idf: number;
  /** Tenant documents that match the word (general recall fields). */
  docs: number;
  split: { phrase: string; idf: number } | null;
  /** Absent on an entry that was never checked. */
  correction?: string | null;
};

const MAX_SPLIT_BUCKETS = 60;

interface PredictedTaxonomy {
  code: string;
  name: string;
  score: number;
}

const LABELLED_DOCS_TTL_MS = 60_000;

@Injectable()
export class HybridSearchService {
  private readonly logger = new Logger(HybridSearchService.name);
  private readonly embeddingBaseUrl: string;
  private readonly embeddingModel: string;
  private readonly runpodApiKey: string;
  private readonly embeddingLocalBaseUrl: string | undefined;
  private readonly needBoostEnabled: boolean;
  private readonly pinLocalityEnabled: boolean;
  private readonly fusionHybridEnabled: boolean;
  private readonly urgencyBoostEnabled: boolean;
  private wordRarityKeys = new BoundedKeyRegistry(
    MAX_WORD_RARITY_CACHE_ENTRIES,
  );

  private readonly embeddingCacheEnabled: boolean;
  private readonly embeddingCacheTtlMs: number;
  private readonly aliasCheckLimitMs: number | undefined;

  constructor(
    private readonly elasticsearchService: ElasticsearchService,
    private readonly configService: ConfigService,
    private readonly tenantConfigService: TenantConfigService,
    private readonly requestCacheService: RequestCacheService,
    private readonly metrics: MetricsService,
  ) {
    this.embeddingBaseUrl =
      this.configService.get<string>('EMBEDDING_BASE_URL');
    this.embeddingModel = this.configService.get<string>('EMBEDDING_MODEL');
    this.runpodApiKey = this.configService.get<string>('RUNPOD_API_KEY');
    this.embeddingLocalBaseUrl =
      this.configService.get<string>('EMBEDDING_LOCAL_BASE_URL')?.trim() ||
      undefined;
    // On by default (ADR 0039 Decision 79, Lucas and David, 2026-11-18).
    // Only `false` turns it off. Only v2 passes needScores, so v1 is unchanged.
    this.needBoostEnabled = envFlag(
      this.configService.get<string>('NEED_BOOST_ENABLED'),
      true,
    );
    this.pinLocalityEnabled = envFlag(
      this.configService.get<string>('V2_PIN_LOCALITY'),
      true,
    );
    this.fusionHybridEnabled = envFlag(
      this.configService.get<string>('V2_FUSION_HYBRID'),
      true,
    );
    this.urgencyBoostEnabled = envFlag(
      this.configService.get<string>('URGENCY_BOOST_ENABLED'),
      false,
    );
    this.embeddingCacheEnabled = envFlag(
      this.configService.get<string>('EMBEDDING_CACHE_ENABLED'),
      true,
    );
    const ttl = Number(
      this.configService.get<string>('EMBEDDING_CACHE_TTL_MS'),
    );
    this.embeddingCacheTtlMs =
      Number.isInteger(ttl) && ttl > 0 ? ttl : DEFAULT_EMBEDDING_CACHE_TTL_MS;
    this.aliasCheckLimitMs = requestCacheLimitEnabled(this.configService)
      ? HYBRID_ALIAS_CHECK_LIMIT_MS
      : undefined;
  }

  /**
   * Counts resources scoped to a set of taxonomy codes for a tenant.
   * Used by the AI search "clarify" flow to show how many resources match a
   * given need category. Scope-only semantics: tenant + taxonomy codes, no
   * free-text query and no geo filtering.
   */
  async getDocumentsCount(
    headers: HeadersDto,
    _query: string,
    taxonomies: string[],
  ): Promise<number> {
    const tenantId = headers['x-tenant-id'];
    const lang = headers['accept-language'] || 'en';

    if (!taxonomies || taxonomies.length === 0) {
      return 0;
    }

    const filter: QueryDslQueryContainer[] = [
      { term: { tenant_id: tenantId } },
      this.buildHardTaxonomyScopeFilter(taxonomies),
    ];

    const cacheKey = hybridDocumentsCountCacheKey(tenantId, lang, taxonomies);

    return this.requestCacheService.getOrSet(cacheKey, async () => {
      try {
        // Resolved on a cache miss only: a cached count needs no index.
        const index = await this.resolveHybridIndex(tenantId, lang);
        const result = await this.metrics.observeDownstream(
          'elasticsearch',
          'hybrid_documents_count',
          () =>
            this.elasticsearchService.count({
              index,
              query: { bool: { filter } },
            }),
        );
        return result.count;
      } catch (error) {
        this.logger.warn(
          `Document count failed for tenant=${tenantId}: ${error.message}`,
        );
        return 0;
      }
    });
  }

  async searchHybrid(
    options: HybridSearchOptions,
  ): Promise<HybridSearchResult> {
    try {
      return await this.runHybrid(options);
    } finally {
      options.batch?.batch.done(options.batch.party);
    }
  }

  createTabBatch(parties: number): TabBatch {
    return new TabBatch(
      parties,
      (requests) => this.runGateBatch(requests),
      (requests) => this.runCopiesBatch(requests),
    );
  }

  private async runHybrid(
    options: HybridSearchOptions,
  ): Promise<HybridSearchResult> {
    const {
      request,
      countRequest,
      facetRequest,
      tenantFacets,
      cutoff,
      lang,
      fused,
      judges,
      nearby,
      fusedOrder,
      nameClaim,
      crisisPinned,
      crisisMore: crisisMoreRead,
      crisisPinsFailed,
      needListFailed,
      dedupeInfo,
      pinsRequest,
      pinsGroupKeyOfDoc,
      countFacets,
      listPage,
      serviceTotal,
      list,
      decided,
    } = await withSpan('hybrid.prepare', async (span) => {
      const prepared = options.decided
        ? await this.showSavedList(options, options.decided)
        : await this.prepareHybridSearch(options, { rank: true, fuse: true });
      span.setAttributes({
        'hybrid.fused': prepared.fused,
        'hybrid.cutoff': prepared.cutoff !== undefined,
        'hybrid.need_counts': prepared.countRequest !== undefined,
      });
      return prepared;
    });

    const needCountsPromise = countRequest
      ? readBesideList('need_counts', () =>
          this.runNeedCounts(
            countRequest,
            options.countCodes ?? [],
            options.nullCountsWithoutNeedTags === true,
            options.countUrgent === true,
          ),
        )
      : Promise.resolve({
          counts: undefined,
          urgent: undefined,
          failed: false,
        });

    const followerRead = this.startFollowerRead(request, dedupeInfo);
    const pinsPromise = pinsRequest
      ? this.readResponsePins(pinsRequest, pinsGroupKeyOfDoc)
      : Promise.resolve(undefined);
    const [data, facetData] = await Promise.all([
      this.metrics.observeDownstream('elasticsearch', 'hybrid_search', () =>
        searchPastWindow(
          (part) =>
            this.elasticsearchService.search<
              SearchSource,
              Record<string, AggregationsStringTermsAggregate>
            >(part),
          request,
        ),
      ),
      facetRequest
        ? readBesideList('filter_counts', () =>
            this.metrics
              .observeDownstream('elasticsearch', 'hybrid_facets', () =>
                this.elasticsearchService.search<
                  unknown,
                  Record<string, AggregationsStringTermsAggregate>
                >(facetRequest),
              )
              .then((counts) => {
                if (isPartialElasticsearchResult(counts)) {
                  throw new Error('partial response');
                }
                return counts;
              })
              .catch((error: Error) => {
                noteDegraded();
                this.logger.warn(`facet counts failed: ${error.message}`);
                return undefined;
              }),
          )
        : undefined,
    ]);

    if (
      listPage &&
      listPage.ids.length > 0 &&
      data.hits.hits.length === 0 &&
      !isPartialElasticsearchResult(data)
    ) {
      throw new ListGoneError();
    }

    const needsSent = (options.selectedNeeds ?? []).length > 0;
    const crisisPinIds = new Set(crisisPinned ?? []);
    const hasPinnedScores = fused || crisisPinIds.size > 0;
    const leadTiers = crisisPinIds.size > 0 && !listPage ? 1 : 0;
    const areaOutlines = options.area?.outlines?.filter(
      (outline): outline is ReachGeometry => outline !== null,
    );
    const milesOf = (source: SearchSource): number | undefined => {
      if (!areaOutlines?.length) return undefined;
      const lonLat = lonLatOf(
        (source as { location?: { point?: unknown } } | undefined)?.location
          ?.point,
      );
      const miles = lonLat ? milesToOutlines(lonLat, areaOutlines) : NaN;
      return Number.isFinite(miles) ? Math.round(miles * 10) / 10 : undefined;
    };
    const toHit = (hit: EsHit<SearchSource>): SearchHit => {
      const miles = milesOf(hit._source);
      const normalizedFacets = SearchUtilsService.normalizeDocFacets(
        hit._source,
        lang,
      );
      return {
        _index: hit._index,
        _id: hit._id,
        // A pinned query scores about 1.7e38, and a filter-only query 0:
        // neither means anything to a caller.
        _score: hasPinnedScores ? null : (hit._score ?? null),
        _source: stripEnrichment({
          ...hit._source,
          facets: normalizedFacets,
        }),
        // A search ordered by the fused ranking sorts by the pinned score
        // (~1.7e38), so it has no sort to show. Name and distance keep theirs.
        ...(fusedOrder
          ? {}
          : { sort: hit.sort?.slice(leadTiers) as number[] | undefined }),
        ...(needsSent
          ? { matched_needs: this.readMatchedNeeds(hit.fields) }
          : {}),
        ...(miles !== undefined ? { distance_miles: miles } : {}),
        ...(crisisPinIds.has(hit._id) ? { crisis_pin: true as const } : {}),
      };
    };
    const leaderHits = inOrderOf(
      listPage?.ids,
      (data.hits.hits ?? []).map(toHit),
    );
    const hits = await this.foldPage({
      options,
      request,
      dedupeInfo,
      leaderHits,
      toHit,
      followerRead,
    });
    const crisisMore = crisisMoreRead
      ? await this.fetchCrisisMore(request, crisisMoreRead, toHit)
      : [];

    const facets = SearchUtilsService.transformAggregations(
      tenantFacets,
      facetData
        ? countFacets
          ? countFacets(facetData)
          : facetData.aggregations
        : data.aggregations,
      lang,
    );

    const rawTotal: unknown = listPage?.total ?? data.hits.total;
    const readTotal: number | null =
      typeof rawTotal === 'number' && Number.isFinite(rawTotal)
        ? rawTotal
        : typeof (rawTotal as { value?: unknown } | null | undefined)?.value ===
              'number' && Number.isFinite((rawTotal as { value: number }).value)
          ? (rawTotal as { value: number }).value
          : null;
    const totalHits =
      readTotal === null ? 0 : (dedupeInfo?.foldTotal ?? readTotal);
    // v2 reads 0 as "no results" and drops needs questions, so an unreadable
    // total is flagged. The shape type is logged, never the value or query.
    const totalUnreadable =
      readTotal === null && options.rankingVersion === 'v2';
    if (totalUnreadable) {
      this.logger.warn(
        `hits.total unreadable (${rawTotal === null ? 'null' : typeof rawTotal}); treated as not counted`,
      );
    }

    const {
      counts: needCounts,
      urgent: urgentCount,
      failed: needCountsFailed,
    } = await needCountsPromise;
    const pins = await pinsPromise;

    return {
      search: {
        took: data.took,
        timed_out: data.timed_out,
        _shards: {
          total: data._shards.total,
          successful: data._shards.successful,
          skipped: data._shards.skipped ?? 0,
          failed: data._shards.failed,
        },
        hits: {
          total: { value: totalHits, relation: 'eq' },
          max_score: hits[0]?._score ?? null,
          hits,
        },
      },
      facets,
      // Omitted entirely when the caller did not opt in, so the response
      // document is unchanged for every existing consumer.
      ...(cutoff ? { relevance_cutoff: cutoff } : {}),
      ...(needCounts ? { needCounts } : {}),
      ...(urgentCount !== undefined ? { urgentCount } : {}),
      ...(needCountsFailed && options.nullCountsWithoutNeedTags === true
        ? { needCountsFailed: true as const }
        : {}),
      ...(totalUnreadable ? { totalCounted: false as const } : {}),
      ...(readTotal !== null && dedupeInfo?.foldTotal !== undefined
        ? { serviceTotal: readTotal }
        : serviceTotal !== undefined
          ? { serviceTotal }
          : {}),
      ...(judges ? { judges } : {}),
      ...(nearby ? { nearby } : {}),
      ...(nameClaim ? { nameClaim } : {}),
      ...(crisisPinned ? { crisisPinned } : {}),
      ...(crisisMore.length > 0 ? { crisisMore } : {}),
      ...(crisisPinsFailed ? { crisisPinsFailed } : {}),
      ...(needListFailed ? { needListFailed } : {}),
      ...(dedupeInfo ? { groupedBy: 'service' as const } : {}),
      ...(list ? { list } : {}),
      ...(decided ? { decided } : {}),
      ...(pins ? { pins } : {}),
      ...(pinsRequest && !pins ? { pinsFailed: true as const } : {}),
    };
  }

  /** Never rejects: a failed read gives no pins, and the page still answers. */
  private async readResponsePins(
    request: SearchRequest,
    groupKeyOfDoc?: ReadonlyMap<string, string>,
  ): Promise<ResponsePin[] | undefined> {
    try {
      const data = await readBesideList('map_pins', () =>
        this.metrics.observeDownstream(
          'elasticsearch',
          'hybrid_response_pins',
          () =>
            this.elasticsearchService.search<
              SearchSource & { sune_needs?: string[] }
            >(request),
        ),
      );
      return toResponsePins(data, groupKeyOfDoc);
    } catch (error) {
      this.logger.warn(`Response pins skipped: ${(error as Error).message}`);
      return undefined;
    }
  }

  private readMatchedNeeds(fields: unknown): string[] {
    const v = (fields as Record<string, unknown> | undefined)?.matched_needs;
    return Array.isArray(v) ? (v as string[]) : [];
  }

  /**
   * Counts per need code. A terms aggregation leaves out zero-count buckets,
   * so every requested code is written with 0 first. A failure returns
   * undefined, which the caller reads as "not counted" (never as all 0).
   */
  private async runNeedCounts(
    request: SearchRequest,
    codes: string[],
    nullWithoutNeedTags = false,
    withUrgent = false,
  ): Promise<{
    counts?: Record<string, number>;
    urgent?: number;
    failed: boolean;
  }> {
    try {
      const data = await this.metrics.observeDownstream(
        'elasticsearch',
        'hybrid_need_counts',
        () =>
          this.elasticsearchService.search<
            unknown,
            Record<string, AggregationsStringTermsAggregate>
          >(request),
      );
      // A part of the counts is not a count (question rule v1; off: as before).
      if (
        nullWithoutNeedTags &&
        (data.timed_out ||
          (data._shards?.failed ?? 0) > 0 ||
          (codes.length > 0 &&
            (!data.aggregations?.need_counts ||
              !data.aggregations.tenant_needs)))
      ) {
        this.logger.warn('Need counts incomplete; treated as not counted');
        return { failed: true };
      }
      const urgentAgg = data.aggregations?.urgent_tagged as unknown as
        { doc_count?: number } | undefined;
      const urgent =
        withUrgent && typeof urgentAgg?.doc_count === 'number'
          ? urgentAgg.doc_count
          : undefined;
      if (codes.length === 0) {
        return urgent === undefined
          ? { failed: true }
          : { urgent, failed: false };
      }
      const tenantNeeds = data.aggregations?.tenant_needs as unknown as
        { with_needs?: { doc_count?: number } } | undefined;
      if (nullWithoutNeedTags && tenantNeeds?.with_needs?.doc_count === 0) {
        this.logger.warn(
          'Tenant index has no docs with sune_needs; need counts treated as not counted',
        );
        return { failed: false };
      }
      const buckets =
        (data.aggregations?.need_counts?.buckets as
          { key: string; doc_count: number }[] | undefined) ?? [];
      const counts: Record<string, number> = Object.fromEntries(
        codes.map((c) => [c, 0]),
      );
      for (const b of buckets) {
        if (b.key in counts) counts[b.key] = b.doc_count;
      }
      return {
        counts,
        ...(urgent !== undefined && { urgent }),
        failed: false,
      };
    } catch (error) {
      this.logger.warn(`Need counts skipped: ${(error as Error).message}`);
      return { failed: true };
    }
  }

  /**
   * The request behind a map's pins: the same population as `searchHybrid`, but
   * unranked by default. Filters alone decide membership here, so embedding the
   * query and running exact cosine over the population would buy only the order
   * of a truncated set. `relevance_cutoff` does read scores, so it keeps them.
   */
  async buildPinsRequest(options: HybridSearchOptions): Promise<{
    request: SearchRequest;
    groupKeyOfDoc?: Map<string, string>;
    needListFailed?: true;
  }> {
    // v2 with text: the pins use the same kept set as the search page, so the
    // map shows what the list shows (plan rule 7). Everything else is unranked.
    const sameKeptSet =
      options.rankingVersion === 'v2' &&
      String(options.query.query ?? '').trim().length > 0;
    const prepare = (call: HybridSearchOptions) =>
      this.prepareHybridSearch(call, {
        rank: sameKeptSet || options.query.relevance_cutoff === 'on',
        fuse: sameKeptSet,
        allCopies: true,
      }).finally(() => call.batch?.batch.done(call.batch.party));
    const {
      request,
      groupKeyOfDoc,
      needListFailed,
      judges,
      crisisPinned,
      crisisPinsFailed,
    } = await (options.list && options.memberNeeds
      ? this.prepareNeedTab(options, prepare)
      : prepare(options));
    if (crisisPinsFailed) noteDegraded();
    const empty = options.showsNothing?.(judges, crisisPinned !== undefined);
    if (empty && options.crisisPinsWhenEmpty) {
      return this.buildPinsRequest({
        ...options,
        crisisPins: options.crisisPinsWhenEmpty,
        crisisPinsWhenEmpty: undefined,
        showsNothing: undefined,
      });
    }

    return {
      request: empty ? { ...request, query: { match_none: {} } } : request,
      ...(groupKeyOfDoc ? { groupKeyOfDoc } : {}),
      ...(needListFailed ? { needListFailed } : {}),
    };
  }

  /** A need tab holds services of its whole list, so the whole list is decided beside it. */
  private async prepareNeedTab<T>(
    options: HybridSearchOptions,
    prepare: (call: HybridSearchOptions) => Promise<T>,
  ): Promise<T> {
    const batch = this.createTabBatch(2);
    const [, tab] = await Promise.all([
      prepare({
        ...options,
        ...options.listNeeds,
        memberNeeds: undefined,
        memberStrong: undefined,
        batch: { batch, party: MAIN_PARTY },
      }),
      prepare({
        ...options,
        crisisPins: undefined,
        batch: { batch, party: MAIN_PARTY + 1 },
      }),
    ]);
    return tab;
  }

  /**
   * Starts everything that does not depend on the classify result: the
   * embedding, tenant facets and search config, word rarity, the keyword,
   * vector and taxonomy lists, the stats request and the taxonomy lookup.
   * Each request starts as soon as its own inputs exist. Call it with the
   * options `searchHybrid` will get (needScores and countCodes may be left
   * out), then pass the handle back as `options.early`. Never throws and never
   * leaves an unhandled rejection: a failure reaches `searchHybrid`.
   */
  startEarlyRetrieval(options: HybridSearchOptions): EarlyRetrieval {
    const stage = withSpan('hybrid.early_start', () =>
      this.runClassifyIndependentStage(options, { rank: true, fuse: true }),
    );
    // The consumer is searchHybrid; this only prevents an unhandled rejection
    // if the request ends before it gets there.
    stage.catch(() => undefined);
    return { stage };
  }

  /** Never rejects. A failed stage or missing word counts give `wordDocs: null`. */
  async earlyTownSignals(early: EarlyRetrieval): Promise<EarlyTownSignals> {
    try {
      const stage1 = (await early.stage) as Awaited<
        ReturnType<typeof this.runClassifyIndependentStage>
      >;
      return { wordDocs: stage1.wordRarity?.docs ?? null };
    } catch {
      return { wordDocs: null };
    }
  }

  /**
   * Counts only, for a request that cannot start the early stage (an area
   * search): the cached tenant document count per content word. Never rejects.
   */
  async townWordSignals(options: {
    headers: HybridSearchOptions['headers'];
    query: Pick<HybridSearchOptions['query'], 'query'>;
  }): Promise<EarlyTownSignals> {
    try {
      const { headers, query: q } = options;
      const tenantId = headers['x-tenant-id'];
      const lang = headers['accept-language'] || 'en';
      const queryStr = typeof q.query === 'string' ? q.query : String(q.query);
      const index = await this.resolveHybridIndex(tenantId, lang);
      const preference = shardPreference(
        'hybrid',
        `${tenantId}|${lang}|${queryStr}`,
      );
      const rarity = await this.getWordRarity(
        index,
        tenantId,
        lang,
        queryStr,
        preference,
      );
      return { wordDocs: rarity?.docs ?? null };
    } catch {
      return { wordDocs: null };
    }
  }

  /** `listed` already passes the filters; a pin that cannot be checked is dropped. */
  private async passingPins(args: {
    index: string;
    preference: string;
    pins: string[];
    listed: string[] | undefined;
    filters: QueryDslQueryContainer[] | undefined;
  }): Promise<string[]> {
    const { index, preference, pins, listed, filters } = args;
    if (!filters) return pins;
    const passing = new Set(listed);
    const unchecked = pins.filter((id) => !passing.has(id));
    try {
      const matching = await this.matchingIds({
        index,
        preference,
        ids: unchecked,
        filters,
      });
      for (const id of matching) passing.add(id);
    } catch (error) {
      noteDegraded();
      this.logger.warn(`pin narrowing failed: ${(error as Error).message}`);
    }
    return pins.filter((id) => passing.has(id));
  }

  /**
   * The ids, out of `ids`, that pass `filters`. Narrows a ranked list that was
   * cut without the facet filters.
   */
  private async matchingIds(args: {
    index: string;
    preference: string;
    ids: string[];
    filters: QueryDslQueryContainer[];
    batch?: BatchSeat;
  }): Promise<Set<string>> {
    const { index, preference, ids, filters, batch } = args;
    if (ids.length === 0) return new Set();
    const known = batch?.batch.narrowed(batch.party, ids, filters);
    if (known) return known;
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += MATCHING_IDS_CHUNK) {
      chunks.push(ids.slice(i, i + MATCHING_IDS_CHUNK));
    }
    const responses = await Promise.all(
      chunks.map((chunk) =>
        this.metrics.observeDownstream(
          'elasticsearch',
          'hybrid_facet_narrow',
          () =>
            this.elasticsearchService.search({
              index,
              preference,
              size: chunk.length,
              _source: false,
              track_total_hits: false,
              query: {
                bool: { filter: [...filters, { ids: { values: chunk } }] },
              },
            }),
        ),
      ),
    );
    return new Set(
      responses.flatMap((res) => res.hits.hits.map((hit) => hit._id as string)),
    );
  }

  /**
   * Followers obey the facet filters like leaders: a follower that fails them
   * leaves its service's fold, so the page and the total count only matching
   * copies. A leader that fails them while a follower matches hands the group
   * to the best-ranked matching follower, who becomes the leader. Returns the
   * followers of the cut services before narrowing, at most the per-service
   * cap as the total counts them (the population a facet count reads, so a
   * chip equals the total after a click), and the promoted leaders.
   */
  private async narrowFollowers(args: {
    index: string;
    preference: string;
    dedupeInfo: DedupeInfo | undefined;
    leaderIds: string[];
    cap: number;
    filters: QueryDslQueryContainer[] | undefined;
    matchingLeaders: Set<string> | undefined;
    batch?: BatchSeat;
  }): Promise<{ shown: string[]; promoted: Map<string, string> }> {
    const { dedupeInfo, leaderIds, cap, filters, index, preference } = args;
    const promoted = new Map<string, string>();
    if (!dedupeInfo || dedupeInfo.degraded) return { shown: [], promoted };
    const keyOf = (id: string) => dedupeInfo.keyOfDoc.get(id);
    const keys = new Set(
      leaderIds.flatMap((id) => {
        const key = keyOf(id);
        return key === undefined ? [] : [key];
      }),
    );
    const followersOf = (key: string) =>
      dedupeInfo.followersByKey.get(key) ?? [];
    const shown = [
      ...new Set([...keys].flatMap((key) => followersOf(key).slice(0, cap))),
    ];
    if (!filters) return { shown, promoted };
    const matching = await this.matchingIds({
      index,
      preference,
      ids: [...new Set([...keys].flatMap(followersOf))],
      filters,
      batch: args.batch,
    });
    for (const leader of leaderIds) {
      const key = keyOf(leader);
      if (key === undefined) continue;
      const all = followersOf(key);
      const kept = all.slice(0, cap).filter((id) => matching.has(id));
      const leaderFails = args.matchingLeaders?.has(leader) === false;
      const [best, ...rest] =
        leaderFails && kept.length === 0
          ? all.filter((id) => matching.has(id)).slice(0, 1)
          : kept;
      if (!leaderFails || best === undefined) {
        dedupeInfo.followersByKey.set(key, kept);
        continue;
      }
      promoted.set(leader, best);
      dedupeInfo.followersByKey.set(key, rest);
      dedupeInfo.copiesByKey.set(key, [
        best,
        ...all.filter((id) => id !== best && matching.has(id)),
      ]);
      dedupeInfo.alsoAtByKey.set(key, rest.length);
      if (!shown.includes(best)) shown.push(best);
    }
    return { shown, promoted };
  }

  /** The part of a search that its request alone decides. */
  private async requestScope(options: HybridSearchOptions) {
    const { headers, query: q } = options;
    const { query, filters, organization_id, coords, distance, age, geo_type } =
      q;
    const { geometry } = options.body || {};
    const tenantId = headers['x-tenant-id'];
    const v2 = options.rankingVersion === 'v2';
    const lang = headers['accept-language'] || 'en';
    const queryStr = typeof query === 'string' ? query : String(query);
    assertQueryLength(queryStr);
    const hardScopeCodes = q.taxonomy ?? [];
    const organizationName = v2 ? organizationNameOf(q) : undefined;

    const index = await this.resolveHybridIndex(tenantId, lang);
    const identity: SearchIdentity = {
      tenantId,
      lang,
      queryStr,
      filters,
      taxonomies: hardScopeCodes,
      coords,
      distance,
      age,
      geoType: geo_type,
      organizationId: organization_id,
      organizationName,
      geometry,
      area: options.area,
    };
    const preference = shardPreference(
      'hybrid',
      searchFingerprint(v2 ? { ...identity, filters: {} } : identity),
    );

    // buildFilters keeps the existing geo semantics: service_area "contains" AND
    // (within `distance` of location.point OR no location.point). In proximity
    // mode there is no top-level "contains", and a listing with no point needs
    // its service_area to contain the search point instead (ISS-2755). A true
    // "service_area OR location-close" would require combining those into a
    // `should` with minimum_should_match: 1 — intentionally NOT changed here.
    const buildScopeFilters = (
      facets: typeof filters,
      list: ResultList | undefined,
    ) => {
      const scope = SearchUtilsService.buildFilters(
        facets,
        coords,
        distance,
        age,
        geo_type,
        geometry,
        organization_id,
        options.area,
        v2 ? 'or-within-facet' : 'and',
        organizationName && { name: organizationName, lang },
      );
      scope.unshift({ term: { tenant_id: tenantId } });
      if (hardScopeCodes.length > 0) {
        scope.push(
          this.buildHardTaxonomyScopeFilter(hardScopeCodes, {
            includeChildren: v2,
            anyCase: v2,
          }),
        );
      }
      for (const picks of list ? [] : (options.memberNeeds ?? [])) {
        scope.push(needMemberFilter(picks));
      }
      return scope;
    };
    const facetGroups = SearchUtilsService.buildFacetFilterGroups(
      filters,
      v2 ? 'or-within-facet' : 'and',
    );

    return {
      tenantId,
      v2,
      lang,
      queryStr,
      index,
      identity,
      preference,
      facetGroups,
      buildScopeFilters,
    };
  }

  private readTenantFacets(tenantId: string): Promise<FacetConfig[]> {
    return readBesideList('filter_counts', () =>
      this.tenantConfigService.getFacets(tenantId),
    );
  }

  /** The scope of a saved list: no embedding, judge, word rarity or taxonomy. */
  private async scopeOfSavedList(
    options: HybridSearchOptions,
  ): Promise<ListScope> {
    const {
      tenantId,
      v2,
      lang,
      queryStr,
      index,
      preference,
      facetGroups,
      buildScopeFilters,
    } = await this.requestScope(options);
    const { filters, sort, coords } = options.query;
    const [tenantFacets, searchConfig] = await Promise.all([
      this.readTenantFacets(tenantId),
      this.tenantConfigService.getSearchConfig(tenantId),
    ]);
    return {
      index,
      preference,
      lang,
      v2,
      tenantFacets,
      facetGroups,
      filters: buildScopeFilters(filters, undefined),
      sort,
      coords,
      orderedByFusion: ordersByFusion(sort, coords),
      rankingPinnedMode: v2RankingPinnedMode({
        mode: SearchUtilsService.resolvePinnedResourcesMode(searchConfig),
        queryStr,
        sort,
      }),
    };
  }

  private async showSavedList(
    options: HybridSearchOptions,
    list: DecidedList,
  ): Promise<PreparedSearch> {
    return this.showList(await this.scopeOfSavedList(options), list, options);
  }

  /**
   * Every read of one page of a decided list: its cards, filter counts, need
   * counts and pins. A fresh search and a saved list both come here.
   */
  private showList(
    scope: ListScope,
    list: DecidedList,
    options: HybridSearchOptions,
    {
      crisisIds = [],
      crisisMoreIds = [],
      copiesFailed = false,
    }: {
      crisisIds?: string[];
      crisisMoreIds?: string[];
      copiesFailed?: boolean;
    } = {},
  ): PreparedSearch {
    const { index, preference, tenantFacets, lang, filters } = scope;
    const { page, limit } = options.query;
    const folds = options.groupBy === 'service';
    const services = list.services.map(({ leader }) => leader);
    const listPage = pageOf(list, page, limit);
    const groupIds = groupIdOfDocs(list);
    const sort = scope.orderedByFusion
      ? undefined
      : this.buildHybridSort(scope.sort, scope.coords, scope.rankingPinnedMode);
    const serviceFacets = this.serviceFacetsOf({
      index,
      preference,
      tenantFacets,
      lang,
      groups: scope.facetGroups,
      ids: [
        ...new Set([...copiesOf(list).flatMap(({ ids }) => ids), ...crisisIds]),
      ],
      keyOf: folds ? groupIds : new Map(),
    });
    const countRequest = this.needCountRequest(options, {
      index,
      preference,
      filters,
      ids: services,
    });
    const pinsRequest = options.withPins
      ? toPinsRequest(
          this.buildListRequest({
            index,
            preference,
            ids: [...new Set([...keptLocationsOf(list), ...crisisMoreIds])],
            within: { filters, alsoIds: [...crisisIds, ...crisisMoreIds] },
          }),
          scope.v2,
          true,
        )
      : undefined;
    const { nameClaim, cutoff, nearby } = list.facts;

    return {
      request: this.buildListRequest({
        index,
        preference,
        ids: listPage.ids,
        selectedNeeds: [...new Set(options.selectedNeeds ?? [])],
        sort,
      }),
      ...(countRequest && { countRequest }),
      ...(serviceFacets && {
        facetRequest: serviceFacets.request,
        countFacets: serviceFacets.count,
      }),
      listPage,
      ...(folds
        ? {
            dedupeInfo: foldInfoOf(
              list,
              listPage.ids,
              followerCapOf(options),
              copiesFailed,
            ),
          }
        : { serviceTotal: services.length }),
      ...(list.facts.list && { list: list.facts.list }),
      tenantFacets,
      cutoff,
      lang,
      fused: true,
      fusedOrder: scope.orderedByFusion,
      ...(nearby && { nearby }),
      ...(nameClaim && { nameClaim: { ...nameClaim, pins: [] } }),
      ...(pinsRequest && { pinsRequest, pinsGroupKeyOfDoc: groupIds }),
    };
  }

  private needCountRequest(
    options: HybridSearchOptions,
    {
      index,
      preference,
      filters,
      ids,
    }: {
      index: string;
      preference: string;
      filters: QueryDslQueryContainer[];
      ids: string[] | undefined;
    },
  ): SearchRequest | undefined {
    const countCodes = options.countCodes ?? [];
    const countUrgent = options.countUrgent === true;
    if (countCodes.length === 0 && !countUrgent) return undefined;
    return {
      index,
      preference,
      size: 0,
      track_total_hits: false,
      // Filters alone define the matched population (should clauses only
      // rank), so a plain filter query counts the same set. Built after
      // the relevance cut, so it counts the cut population: option
      // results_count and the result total stay comparable in finalize.
      // With a kept set (fusion), the same ids as the page. Under
      // sort=distance with coords the count does NOT hide services with
      // no map point (Lucas 2026-11-23): an option count can be above
      // the page total there, by design.
      query: {
        bool: {
          filter: [...filters, ...(ids ? [{ ids: { values: ids } }] : [])],
        },
      },
      aggs: {
        ...(countUrgent && {
          urgent_tagged: {
            filter: {
              bool: {
                should: ['U-1', 'U-2'].map((code) => ({
                  rank_feature: { field: `sune_urgency_weights.${code}` },
                })),
                minimum_should_match: 1,
              },
            },
          },
        }),
        // Tenant-wide, ignoring the search filters (a global agg): does
        // this tenant's index hold any doc with `sune_needs`? If not,
        // every count would be a false 0, so runNeedCounts reports
        // "not counted" instead.
        ...(options.nullCountsWithoutNeedTags &&
          countCodes.length > 0 && {
            tenant_needs: {
              global: {},
              aggs: {
                with_needs: {
                  filter: {
                    bool: {
                      filter: [
                        {
                          term: {
                            tenant_id: options.headers['x-tenant-id'],
                          },
                        },
                        { exists: { field: 'sune_needs' } },
                      ],
                    },
                  },
                },
              },
            },
          }),
        ...(countCodes.length > 0 && {
          need_counts: {
            terms: {
              field: 'sune_needs',
              include: countCodes,
              size: countCodes.length,
            },
          },
        }),
      },
    };
  }

  /**
   * Stage 1 of prepareHybridSearch: everything that depends only on the
   * request and the query vector, never on classify or the rules. The keyword
   * list starts when word rarity resolves, the vector list and the taxonomy
   * lookup when the embedding resolves, the taxonomy list when the lookup
   * resolves, and the stats request once facets and search config are in.
   */
  private async runClassifyIndependentStage(
    options: HybridSearchOptions,
    { rank, fuse }: { rank: boolean; fuse: boolean },
  ) {
    const { query: q } = options;
    const { filters, coords, sort } = q;
    const {
      tenantId,
      v2,
      lang,
      queryStr,
      index,
      identity,
      preference,
      facetGroups,
      buildScopeFilters,
    } = await this.requestScope(options);

    const documentFacts = this.documentFactsReads(index, preference);

    this.logger.debug(
      `Hybrid search — tenant=${tenantId}, index=${index}, query: ${describeQueryForLog(queryStr)}`,
    );

    // Browse mode (empty query): skip embedding — many embedding servers 400 on
    // empty input, causing a 503. Filters + sort carry the result set; vector
    // scoring is simply omitted for browse.
    const wantsVector = rank && queryStr.trim().length > 0;

    // Known before any await. With the probe cut (cut on, no fusion) the lists
    // wait for the cut's `ids` filter, so nothing starts early.
    const cutoffRequested = (q.relevance_cutoff ?? 'off') === 'on';
    // The embedding is not a condition: a missing vector is a failed vector
    // list, and the other lists still fuse.
    const hasQuery = queryStr.trim().length > 0;
    const browsesWithPicks =
      !hasQuery &&
      this.needBoostEnabled &&
      (options.selectedNeeds ?? []).length > 0 &&
      ordersByFusion(sort, coords);
    const fuseEligible = this.shouldFuse({
      fuse,
      v2,
      rank,
      queryStr,
      browsesWithPicks,
    });
    const list: ResultList | undefined =
      cutoffRequested && fuseEligible && hasQuery
        ? (options.list ?? 'best')
        : undefined;
    const probeCut = cutoffRequested && !list;
    const listSize = list && JUDGE_ROWS;

    // The relevance cut runs on the search without its facet filters, then the
    // facet filters narrow the kept set, so a facet count equals the results
    // after a click.
    const cutFilters = buildScopeFilters(v2 ? {} : filters, list);
    const baseFilters = buildScopeFilters(filters, list);
    const facetFilters = Object.values(facetGroups).flat();

    const startLists = fuseEligible && !probeCut;
    const listFilters = list ? cutFilters : baseFilters;
    const crisisDedupe =
      fuseEligible &&
      hasQuery &&
      (list !== undefined || options.groupBy === 'service');
    const dedupe =
      crisisDedupe &&
      (list !== undefined || (sort ?? 'relevance') === 'relevance');

    const embedPromise: Promise<number[] | undefined> = wantsVector
      ? (options.queryVector ??
        this.startEmbedding(queryStr, options.rankingVersion))
      : Promise.resolve(undefined);
    const facetsPromise = this.readTenantFacets(tenantId);
    const searchConfigPromise =
      this.tenantConfigService.getSearchConfig(tenantId);
    const wordRarityPromise: Promise<WordRarity> =
      v2 && wantsVector
        ? withSpan('hybrid.word_rarity', async (span) => {
            const rarity = await this.getWordRarity(
              index,
              tenantId,
              lang,
              queryStr,
              preference,
            );
            span.setAttribute(
              'hybrid.typo_clauses',
              rarity?.typoClauses ?? true,
            );
            return rarity;
          })
        : Promise.resolve(null);

    // The keyword list needs word rarity only, not the embedding.
    const keywordPromise: Promise<RankedList | undefined> | undefined =
      startLists
        ? wordRarityPromise.then((wordRarity) =>
            this.fetchKeywordList({
              index,
              preference,
              documentFacts,
              filters: [...listFilters],
              queryStr,
              wordRarity,
              keyword: true,
              nameWords: options.nameWords,
              dedupe,
              listSize,
            }),
          )
        : undefined;
    // The vector list needs the embedding only, not word rarity.
    const vectorPromise: Promise<RankedList | undefined> | undefined =
      startLists
        ? embedPromise.then((queryVector) =>
            queryVector
              ? this.fetchVectorList({
                  index,
                  preference,
                  documentFacts,
                  filters: [...listFilters],
                  queryVector,
                  dedupe,
                  listSize,
                })
              : undefined,
          )
        : undefined;
    // Taxonomy prediction requires a query vector; skip if embedding was
    // skipped (browse) or failed (lexical fallback). It needs the embedding
    // only, not facets, search config or word rarity.
    const taxonomyStart = embedPromise.then(async (queryVector) => ({
      queryVector,
      predicted: queryVector
        ? await this.getTaxonomyCodes(queryVector, tenantId, preference, v2)
        : [],
    }));
    const taxonomyPromise: Promise<RankedList | undefined> | undefined =
      startLists
        ? taxonomyStart.then(({ queryVector, predicted }) => {
            if (!predicted) throw new Error('taxonomy code lookup failed');
            return queryVector
              ? this.fetchTaxonomyList({
                  index,
                  preference,
                  documentFacts,
                  filters: [...listFilters],
                  queryStr,
                  queryVector,
                  predicted,
                  dedupe,
                  listSize,
                })
              : undefined;
          })
        : undefined;
    // The stage or fetchFusedOrder handles a rejection. These side branches
    // only keep a request that nobody awaits from being reported as unhandled,
    // for example when the embedding fails after the keyword list started.
    for (const early of [
      keywordPromise,
      vectorPromise,
      taxonomyPromise,
      taxonomyStart,
    ]) {
      early?.catch(() => undefined);
    }

    const [queryVector, tenantFacets, searchConfig, wordRarity] =
      await Promise.all([
        embedPromise,
        facetsPromise,
        searchConfigPromise,
        wordRarityPromise,
      ]);
    const keyword = true;

    const pinnedMode =
      SearchUtilsService.resolvePinnedResourcesMode(searchConfig);
    // v2 with a query: no pinned bonus anywhere in the ranking; the gate below
    // decides which pinned services lead (Lucas 2026-11-18). v1 and browse keep pinnedMode.
    const gateByQuery = pinnedGateUsesQuery({ v2, rank, queryStr });
    // v2 ranked requests treat boost and top as one state (v2RankingPinnedMode).
    const rankingPinnedMode: PinnedResourcesMode =
      v2 && rank
        ? v2RankingPinnedMode({ mode: pinnedMode, queryStr, sort })
        : gateByQuery
          ? 'ignore'
          : pinnedMode;
    const crisisGateActive = gateByQuery && pinnedMode !== 'ignore';
    const gateActive =
      crisisGateActive && (sort ?? 'relevance') === 'relevance';

    // Handed to fetchFusedOrder, which awaits the original promises: a failed
    // list is logged and the surviving lists fuse.
    const earlyLists: EarlyLists | undefined =
      fuseEligible && !probeCut
        ? {
            keyword: keywordPromise!,
            vector: vectorPromise!,
            taxonomy: taxonomyPromise!,
          }
        : undefined;

    const scopedFacets = v2 && (facetFilters.length > 0 || dedupe);
    const aggs = scopedFacets
      ? undefined
      : SearchUtilsService.buildFacetAggregations(tenantFacets, lang);
    const facetAggs = scopedFacets
      ? SearchUtilsService.buildScopedFacetAggregations(
          tenantFacets,
          lang,
          facetGroups,
        )
      : undefined;
    const { predicted: predictedTaxonomies = [] } = await taxonomyStart;

    this.logger.log(
      `[Hybrid search] - query: ${describeQueryForLog(queryStr)} | predicted codes: [${predictedTaxonomies
        .map((t) => t.code)
        .join(', ')}] | names: [${predictedTaxonomies
        .map((t) => t.name)
        .join(', ')}]`,
    );

    return {
      v2,
      lang,
      queryStr,
      index,
      preference,
      documentFacts,
      identity,
      wantsVector,
      queryVector,
      tenantFacets,
      pinnedMode,
      rankingPinnedMode,
      gateActive,
      crisisGateActive,
      crisisDedupe,
      wordRarity,
      keyword,
      probeCut,
      fuseEligible,
      dedupe,
      list,
      listSize,
      baseFilters,
      cutFilters,
      facetFilters,
      facetGroups,
      earlyLists,
      aggs,
      facetAggs,
      predictedTaxonomies,
    };
  }

  private async prepareHybridSearch(
    options: HybridSearchOptions,
    {
      rank,
      fuse,
      allCopies = false,
    }: { rank: boolean; fuse: boolean; allCopies?: boolean },
  ): Promise<PreparedSearch> {
    const stage1 = options.early
      ? ((await options.early.stage) as Awaited<
          ReturnType<typeof this.runClassifyIndependentStage>
        >)
      : await this.runClassifyIndependentStage(options, { rank, fuse });
    const {
      v2,
      lang,
      queryStr,
      index,
      preference,
      documentFacts,
      identity,
      wantsVector,
      queryVector,
      tenantFacets,
      pinnedMode,
      rankingPinnedMode,
      gateActive,
      crisisGateActive,
      crisisDedupe,
      wordRarity,
      keyword,
      probeCut,
      fuseEligible,
      dedupe,
      list,
      listSize,
      facetGroups,
      earlyLists,
      aggs,
      facetAggs,
      predictedTaxonomies,
    } = stage1;
    const sharedStageMembers =
      options.early || list
        ? (options.memberNeeds ?? []).map(needMemberFilter)
        : [];
    const baseFilters = [...stage1.baseFilters, ...sharedStageMembers];
    const cutFilters = [
      ...stage1.cutFilters,
      ...(list ? [] : sharedStageMembers),
    ];
    const { facetFilters } = stage1;
    const scopeFilters = [...cutFilters];
    const listFilters = list ? cutFilters : baseFilters;
    const { query: q } = options;
    const { page, limit, coords, distance } = q;
    const noTextSort = (picked: SearchResourcesQueryDto['sort']) =>
      noTextOrder({
        sort: picked,
        picks: options.selectedNeeds,
        taxonomy: q.taxonomy,
        coords,
        regionIds: options.area?.regionIds,
      });
    const sort = v2 && !queryStr.trim() ? noTextSort(q.sort) : q.sort;

    // Stage 2: everything below depends on needScores, the cutoff probe or the
    // selected needs.
    const activeNeeds = (options.needScores ?? []).filter(
      (n) =>
        (n.tier === 'tier1' || n.tier === 'tier2') &&
        n.code !== 'N-X' &&
        n.score >= needBoostGateOf(n.tier),
    );
    const { urgencyBoost } = options;
    const urgencyTerms: NeedScore[] =
      this.urgencyBoostEnabled &&
      urgencyBoost &&
      isBoostableUrgency(urgencyBoost.code, urgencyBoost.score)
        ? [
            {
              code: urgencyBoost.code,
              tier: 'urgency',
              score: urgencyBoost.score,
            },
          ]
        : [];
    const boostTerms = [
      ...(this.needBoostEnabled ? activeNeeds : []),
      ...urgencyTerms,
    ];
    const boostActive = rank && boostTerms.length > 0;

    // Opt-in only (ISS-1752). With `relevance_cutoff` absent or `off` nothing
    // below runs, no extra Elasticsearch call is made, and the request built
    // further down is identical to what it has always been.
    let cutoff: RelevanceCutoffDto | undefined;

    // Need boost (ISS-2745). Runs only with the switch on, a ranked request and
    // at least one need at or above the gate; otherwise nothing below runs and
    // the request is unchanged.

    // The same inputs for every need-boost top-score request below.
    const needBoostTopScore = (): Promise<number> =>
      this.fetchNeedBoostTopScore({
        index,
        preference,
        queryStr,
        queryVector,
        predicted: predictedTaxonomies,
        filters: [...baseFilters],
        coords,
        distance: distance ?? 0,
        pinnedMode: rankingPinnedMode,
        wordRarity,
        keyword,
        v2,
      });
    // v2 with the cutoff and the boost both active: the cut happens after the
    // boost (ADR 0039, option A). The probe sizes its own boost, so the main
    // search's top-score call no longer needs the cut's ids and starts now, in
    // parallel with the probe's own top-score call. v1 keeps its old order.
    const boostTopScorePromise =
      probeCut && v2 && boostActive ? needBoostTopScore() : undefined;
    let probeKeptIds: string[] | null = null;
    const runCutoffProbe = async (needs: NeedScore[] | undefined) => {
      const cacheKey = relevanceCutoffCacheKey({
        ...identity,
        ...(v2 && { filters: {} }),
        pinnedMode,
        rankingVersion: v2 ? 'v2' : 'v1',
        needs,
      });

      const runProbe = () =>
        withSpan('hybrid.cutoff_probe', () =>
          this.probeRelevanceCutoff({
            index,
            preference,
            queryStr,
            queryVector,
            predicted: predictedTaxonomies,
            filters: cutFilters,
            pinnedMode,
            wordRarity,
            keyword,
            needs,
            v2,
          }),
        );

      // Cached so pages 2..n of one search reuse a single probe rather than
      // re-running it — and so the kept set cannot drift between pages. A v2
      // probe scored after a failed rarity lookup (null) is flat; caching it
      // would cut later pages, whose lookup succeeds, with that flat probe.
      const rarityFailed = v2 && wantsVector && wordRarity === null;
      const cachedProbe = (compute: typeof runProbe) =>
        this.requestCacheService.getOrSet(
          cacheKey,
          compute,
          CUTOFF_PROBE_TTL_MS,
        );
      const probed = rarityFailed
        ? await runProbe()
        : v2
          ? await getOrSetComplete(cachedProbe, runProbe)
          : await cachedProbe(runProbe);

      cutoff = probed.cutoff;

      probeKeptIds = probed.keptIds;
      if (probed.keptIds) {
        // Cut by relevance, then let `sort` order whatever survived. Applying
        // the cut as a membership filter (rather than a score threshold) is
        // what keeps this coherent under sort=distance|name|organization,
        // where the returned hits are not in score order at all.
        baseFilters.push({ ids: { values: probed.keptIds } });
        scopeFilters.push({ ids: { values: probed.keptIds } });
      }
    };

    const probeNeeds =
      boostTopScorePromise !== undefined ? boostTerms : undefined;

    if (probeCut) {
      await runCutoffProbe(probeNeeds);
    }

    // v2 sort=distance with a search point: nearest first. A service with no
    // map point (virtual, hotline) is not hidden (Lucas 2026-11-23, David on
    // PR #364, ADR 0039 Decision 83). Its sort value is Infinity, so it ranks
    // at the fixed distance after every service with a point; the summed path
    // gives the same service `virtualDistanceWeight()`. Nothing is filtered, so
    // the counts and the page total agree.
    const distanceWithPoint =
      v2 && sort === 'distance' && coords !== undefined && coords.length === 2;
    // The kept set is ordered by the fused ranking when the sort is relevance,
    // or distance without a point (it falls back to relevance).
    const orderedByFusion = ordersByFusion(sort, coords);
    if (!orderedByFusion) options.rankTrace?.sortReplacesPoints();
    // Near-you list: sort relevance with a point and no area (plan rule 2).
    const presentOutlines = options.area?.outlines?.filter(
      (outline): outline is ReachGeometry => outline !== null,
    );
    const outlines = presentOutlines?.length ? presentOutlines : undefined;
    const nearYou =
      (sort ?? 'relevance') === 'relevance' &&
      coords !== undefined &&
      coords.length === 2 &&
      !options.area?.regionIds.length;
    const bestFirst = orderedByFusion && !(sort === 'distance' && outlines);
    const nearestStrict = distanceWithPoint === true;
    const wantsMeters =
      (nearYou || distanceWithPoint === true) &&
      !options.area?.regionIds.length;

    // v2 pinned gate: starts here, after the cut's ids filter, and runs in
    // parallel with the need-boost top score and the fused order.
    const gateKeys = new Map<string, string>();
    const gatePromise: Promise<PinnedGate> = gateActive
      ? this.fetchPinnedGate(
          {
            keysOut: gateKeys,
            index,
            preference,
            queryStr,
            queryVector,
            predicted: predictedTaxonomies,
            filters: [...baseFilters],
            wordRarity,
            keyword,
            coords,
            distance: distance ?? 0,
            v2,
            outlines,
          },
          options.batch,
        )
      : Promise.resolve({ ids: [] });
    if (!gateActive) options.batch?.batch.gate.skip(options.batch.party);

    const browseOrder = queryStr.trim()
      ? undefined
      : (
          filters: QueryDslQueryContainer[],
          order: SearchResourcesQueryDto['sort'],
          orderPinnedMode: PinnedResourcesMode,
        ): BrowseOrder => ({
          query: this.buildHybridScoredQuery({
            queryStr,
            queryVector,
            predicted: predictedTaxonomies,
            filters,
            coords,
            distance: distance ?? 0,
            pinnedMode: orderPinnedMode,
            wordRarity,
            keyword,
            v2,
          }),
          sort: this.buildHybridSort(order, coords, orderPinnedMode),
        });
    const unsortedBrowseOrder =
      browseOrder &&
      ((filters: QueryDslQueryContainer[]) =>
        browseOrder(
          filters,
          noTextSort(undefined),
          v2RankingPinnedMode({ mode: pinnedMode, queryStr, sort: undefined }),
        ));

    const crisisPins = options.crisisPins;
    const crisisLineCount = (crisisPins?.count ?? 0) + (crisisPins?.more ?? 0);
    const crisisKeys = new Map<string, string>();
    const crisisPoolWith = (stateArea: AreaFilter | undefined) => {
      const scope = this.crisisScope(options, coords);
      return this.fetchCrisisPool({
        index,
        preference,
        documentFacts,
        ...scope,
        filters: [
          ...scope.filters,
          ...(stateArea
            ? [SearchUtilsService.buildRegionFilter(stateArea)]
            : []),
        ],
        queryStr,
        queryVector,
        predicted: predictedTaxonomies,
        wordRarity,
        keyword,
        needs: boostActive ? boostTerms : [],
        eligibility: options.eligibility,
        gate: crisisGateActive,
        coords,
        pool: crisisPins!.pool,
        browseOrder: unsortedBrowseOrder,
        dedupe: crisisDedupe,
        keysOut: crisisKeys,
        count: crisisLineCount * CRISIS_CANDIDATE_FACTOR,
      });
    };
    const crisisPromise: Promise<string[] | null> =
      v2 && crisisPins && crisisPins.count > 0
        ? crisisPoolWith(crisisPins.stateArea)
            .then((ids) => {
              if (!crisisPins.stateArea || (ids !== null && ids.length > 0)) {
                return ids;
              }
              if (ids === null) noteDegraded();
              return crisisPoolWith(undefined);
            })
            .then((ids) =>
              ids === null
                ? null
                : this.dropRepeatedCrisisLines(
                    { index, preference, serviceKeys: crisisKeys },
                    ids,
                    crisisLineCount,
                  ),
            )
        : Promise.resolve([]);

    let needShould: QueryDslQueryContainer[] = [];

    if (boostTopScorePromise) {
      // Already started before the cutoff probe (v2, cutoff on).
      const topScore = await boostTopScorePromise;
      if (topScore > 0) {
        needShould = this.buildNeedBoostClauses(boostTerms, topScore);
      }
    } else if (boostActive && !(fuseEligible && !probeCut)) {
      // Not fused, or the probe cut is on: the top-score request is sent here.
      // A fused request (fusedCut or no cut) skips it: the need list replaces
      // the boost, so the organic tail after the fused top 100 has no need
      // boost. If the fusion fails, the block after the fusion call restores
      // today's boost.
      const topScore = await needBoostTopScore();
      if (topScore > 0) {
        needShould = this.buildNeedBoostClauses(boostTerms, topScore);
      }
    }

    let fusedIds: string[] | undefined;
    let pageIds: string[] | undefined;
    let pageFollowerIds: string[] = [];
    const followerCap = followerCapOf(options);
    let keptSetEmpty = false;
    let judges: Judges | undefined;
    let nearby: 'some' | 'none' | undefined;
    let probeFallback = false;
    let nameHits: NameHits | undefined;
    let dedupeInfo: DedupeInfo | undefined;
    let claimOrder: string[] | undefined;
    let narrowsByFacet = false;
    let listCut: ListCut | undefined;
    let listedCopies: [string, string[]][] = [];
    const strongOut: { ids?: string[]; failed?: true } = {};
    if (fuseEligible) {
      // `baseFilters` already holds the relevance-cutoff `ids` filter when the
      // cutoff ran, so the lists only see kept services. The cutoff decides
      // membership from today's scores; fusion only orders.
      const fusedOrder = await withSpan('hybrid.fused_order', () =>
        this.fetchFusedOrder({
          index,
          preference,
          documentFacts,
          filters: listFilters,
          queryStr,
          queryVector,
          predicted: predictedTaxonomies,
          wordRarity,
          keyword,
          needs: boostActive ? boostTerms : [],
          nameWords: options.nameWords,
          nameWordsWithPlace: options.nameWordsWithPlace,
          eligibility: options.eligibility,
          earlyLists,
          coords,
          nearYou,
          dedupe,
          list,
          listSize,
          bestFirst,
          distance,
          ...(outlines && {
            outlines,
            outlineBandMiles: options.area?.distance,
            sortByOutline:
              sort === 'distance' &&
              (coords === undefined || coords.length !== 2),
          }),
          wantsMeters,
          strictDistance: nearestStrict,
          fusionPlanFor: options.fusionPlanFor,
          rankTrace: options.rankTrace,
          crisisRequested: crisisPins !== undefined && crisisPins.count > 0,
          ...(options.memberStrong && {
            strongOut,
            cacheNeedList: !options.decidesAgain,
            strongAreas: options.memberNeeds,
          }),
          batch: options.batch,
          narrowFilters: () => {
            const strong = strongOut.ids
              ? [{ ids: { values: strongOut.ids } }]
              : [];
            return facetFilters.length > 0 ||
              sharedStageMembers.length > 0 ||
              strong.length > 0
              ? [...baseFilters, ...strong]
              : undefined;
          },
          ...(browseOrder && {
            browse: browseOrder(listFilters, sort, rankingPinnedMode),
          }),
        }),
      );
      options.batch?.batch.copies.skip(options.batch.party);
      listCut = fusedOrder.listCut;
      if (listCut) cutoff = this.listCutoff(listCut);
      fusedIds = fusedOrder.ids;
      const tenantId = options.headers['x-tenant-id'];
      dedupeInfo = fusedOrder.dedupe && {
        ...fusedOrder.dedupe,
        publicKey: (key) => publicGroupKey(tenantId, key),
      };
      nameHits = fusedOrder.names;
      claimOrder = fusedOrder.claimIds;
      if (list && fusedOrder.failed) {
        probeFallback = true;
        await runCutoffProbe(boostActive ? boostTerms : undefined);
      }
      if (list && dedupeInfo) {
        listedCopies = [...dedupeInfo.copiesByKey];
      }
      const strongFilter: QueryDslQueryContainer[] = strongOut.ids
        ? [{ ids: { values: strongOut.ids } }]
        : [];
      baseFilters.push(...strongFilter);
      scopeFilters.push(...strongFilter);
      narrowsByFacet =
        (list !== undefined && facetFilters.length > 0) ||
        sharedStageMembers.length > 0 ||
        strongFilter.length > 0;
      if (
        fusedIds !== undefined &&
        (facetFilters.length > 0 ||
          sharedStageMembers.length > 0 ||
          strongFilter.length > 0 ||
          dedupeInfo !== undefined)
      ) {
        try {
          pageIds = fusedIds;
          const matching = narrowsByFacet
            ? await this.matchingIds({
                index,
                preference,
                ids: fusedIds,
                filters: baseFilters,
                batch: options.batch,
              })
            : undefined;
          const narrowed = await this.narrowFollowers({
            index,
            preference,
            dedupeInfo,
            leaderIds: pageIds,
            cap: followerCap,
            filters: narrowsByFacet ? baseFilters : undefined,
            matchingLeaders: matching,
            batch: options.batch,
          });
          pageFollowerIds = narrowed.shown;
          if (matching) {
            const promotedIds = new Set(narrowed.promoted.values());
            const promote = (id: string) =>
              matching.has(id) ? id : (narrowed.promoted.get(id) ?? id);
            const survives = (id: string) =>
              matching.has(id) || promotedIds.has(id);
            fusedIds = fusedIds.map(promote).filter(survives);
            claimOrder = claimOrder?.map(promote).filter(survives);
            keptSetEmpty = fusedIds.length === 0;
          }
        } catch (error) {
          noteDegraded();
          this.logger.warn(
            `facet narrowing failed: ${(error as Error).message}`,
          );
          fusedIds = undefined;
          claimOrder = undefined;
          dedupeInfo = undefined;
          pageIds = undefined;
          pageFollowerIds = [];
          keptSetEmpty = false;
          if (listCut) {
            listCut = undefined;
            cutoff = undefined;
            probeFallback = true;
            await runCutoffProbe(boostActive ? boostTerms : undefined);
          }
        }
      }
      // The weak-match test needs the keyword judge; without it no weak match.
      judges = keyword ? fusedOrder.judges : undefined;
      const probeByDesign =
        dedupeInfo !== undefined && fusedOrder.judges !== undefined;
      if (
        (!probeFallback || probeByDesign) &&
        fusedIds !== undefined &&
        fusedOrder.meters !== undefined
      ) {
        const kept = probeKeptIds && new Set(probeKeptIds);
        nearby = nearbyOf(
          kept ? fusedIds.filter((id) => kept.has(id)) : fusedIds,
          fusedOrder.meters,
          NEARBY_EDGE_MILES,
        );
      }

      if (fusedIds === undefined && boostActive && !probeCut) {
        // Fusion failed after the top-score request was skipped: fall back
        // to today's summed ranking, need boost included.
        const topScore = await needBoostTopScore();
        if (topScore > 0) {
          needShould = this.buildNeedBoostClauses(boostTerms, topScore);
        }
      }
    }

    if (options.memberStrong && !fuseEligible && boostActive) {
      let needList: RankedList | undefined;
      try {
        needList = await this.fetchNeedList(
          {
            index,
            preference,
            documentFacts,
            cacheNeedList: !options.decidesAgain,
            strongAreas: options.memberNeeds,
          },
          baseFilters,
          boostTerms,
        );
      } catch (error) {
        this.logger.warn(`RRF need list failed: ${(error as Error).message}`);
      }
      if (!needList || needList.partial || !needList.strong) {
        strongOut.failed = true;
        noteDegraded();
      }
      strongOut.ids = strongIdsOf(needList);
      const strongFilter = [{ ids: { values: strongOut.ids } }];
      baseFilters.push(...strongFilter);
      scopeFilters.push(...strongFilter);
    }

    const { ids: gateIds, outlineMeters } = await gatePromise;
    const tabMembers = strongOut.ids && new Set(strongOut.ids);
    const inTab = (ids: string[]) =>
      tabMembers ? ids.filter((id) => tabMembers.has(id)) : ids;
    const keyOf = (id: string) =>
      dedupeInfo?.keyOfDoc.get(id) ?? gateKeys.get(id) ?? id;
    const bestKeys = listCut?.best;
    const shownBest = new Set(
      (fusedIds ?? []).map(keyOf).filter((key) => bestKeys?.has(key)),
    );
    const liftable = (ids: string[]) =>
      bestKeys ? ids.filter((id) => shownBest.has(keyOf(id))) : ids;
    const gatedOnlyIds = liftable(inTab(gateIds));
    const nameClaim =
      nameHits && (options.nameWords ?? []).length > 0
        ? claimName({
            words: options.nameWords!,
            wordsWithPlace: options.nameWordsWithPlace,
            list: nameHits,
            unknownWords: wordRarity?.unknown ?? null,
            fusedIds: claimOrder ?? fusedIds,
          })
        : undefined;
    // The claim holds on every sort; only a relevance order is changed by it.
    const namedIds =
      (sort ?? 'relevance') === 'relevance'
        ? await this.passingPins({
            index,
            preference,
            pins: liftable(inTab(nameClaim?.pins ?? [])),
            listed: fusedIds,
            filters: narrowsByFacet ? baseFilters : undefined,
          })
        : [];
    const crisisRead = await crisisPromise;
    if (dedupeInfo) {
      for (const [id, key] of crisisKeys) {
        if (!dedupeInfo.keyOfDoc.has(id)) dedupeInfo.keyOfDoc.set(id, key);
      }
    }
    const pinCount = crisisPins?.count ?? 0;
    const crisisIds = (crisisRead ?? []).slice(0, pinCount);
    const crisisMoreIds = (crisisRead ?? []).slice(pinCount);
    const crisisLineIds = [...crisisIds, ...crisisMoreIds];
    const crisisSet = new Set(crisisIds);
    const earlierPinned = new Set([...crisisIds, ...namedIds]);
    const knownKeyOf = (id: string) =>
      dedupeInfo?.keyOfDoc.get(id) ??
      crisisKeys.get(id) ??
      gateKeys.get(id) ??
      nameHits?.keys?.get(id);
    const gatedPinnedIds = foldPinsByService(
      [
        ...crisisIds,
        ...(crisisPins?.only
          ? []
          : [
              ...namedIds.filter((id) => !crisisSet.has(id)),
              ...gatedOnlyIds.filter((id) => !earlierPinned.has(id)),
            ]),
      ],
      knownKeyOf,
      crisisSet,
    ).slice(0, RRF_LIST_SIZE);
    const serviceOfPin = (id: string) => knownKeyOf(id) ?? id;
    let extras: string[] = [];
    if (bestKeys && bestFirst && fusedIds !== undefined) {
      extras = fusedIds.filter((id) => !bestKeys.has(keyOf(id)));
      fusedIds = fusedIds.filter((id) => bestKeys.has(keyOf(id)));
    }
    if (gatedPinnedIds.length > 0 && fusedIds !== undefined) {
      const gated = new Set(gatedPinnedIds);
      const pinnedKeys = new Set<string>();
      if (dedupeInfo) {
        for (const id of gatedPinnedIds) {
          const key = dedupeInfo.keyOfDoc.get(id);
          if (key !== undefined) pinnedKeys.add(key);
        }
      }
      const sameServiceAsPinned = (id: string) => {
        const key = dedupeInfo?.keyOfDoc.get(id);
        return key !== undefined && pinnedKeys.has(key);
      };
      const unpinned = (id: string) =>
        !gated.has(id) && !sameServiceAsPinned(id);
      for (const id of [...fusedIds, ...extras]) {
        const key = dedupeInfo?.keyOfDoc.get(id);
        if (key === undefined || !pinnedKeys.has(key) || gated.has(id))
          continue;
        const followers = dedupeInfo?.followersByKey.get(key) ?? [];
        dedupeInfo?.followersByKey.set(
          key,
          [id, ...followers].filter((copy) => !gated.has(copy)),
        );
      }
      const { rankTrace } = options;
      rankTrace?.place('tenant_pin', gatedPinnedIds, serviceOfPin);
      rankTrace?.place(
        'name_match',
        gatedPinnedIds.filter((id) => namedIds.includes(id)),
        serviceOfPin,
      );
      rankTrace?.place(
        'crisis_pin',
        gatedPinnedIds.filter((id) => crisisSet.has(id)),
        serviceOfPin,
      );
      extras = extras.filter(unpinned);
      fusedIds = [...gatedPinnedIds, ...fusedIds.filter(unpinned)].slice(
        0,
        list ? undefined : RRF_LIST_SIZE,
      );
      const farCandidates = gatedPinnedIds.filter((id) => !crisisSet.has(id));
      if (
        this.pinLocalityEnabled &&
        (sort ?? 'relevance') === 'relevance' &&
        farCandidates.length > 0
      ) {
        let meters: Map<string, number> | undefined;
        let radiusMiles = distance ?? 0;
        if (coords !== undefined && coords.length === 2) {
          meters = await this.fetchPinMeters(
            { index, preference },
            baseFilters,
            farCandidates,
            coords,
          );
        } else if (outlines) {
          radiusMiles = options.area?.distance ?? 0;
          const fromGate = new Set(gatedOnlyIds);
          const missing = farCandidates.filter((id) => !fromGate.has(id));
          meters = new Map(outlineMeters);
          if (missing.length > 0) {
            const read = await this.fetchPinOutlineMeters(
              { index, preference },
              baseFilters,
              missing,
              outlines,
            );
            for (const [id, value] of read) meters.set(id, value);
          }
        }
        if (meters) {
          const before = fusedIds;
          fusedIds = demoteFarPins({
            ordered: before,
            crisisIds,
            pinIds: farCandidates,
            meters,
            radiusMiles,
          });
          const after = fusedIds;
          rankTrace?.place(
            'pin_too_far',
            farCandidates.filter(
              (id) => before.indexOf(id) !== after.indexOf(id),
            ),
            serviceOfPin,
          );
        }
      }
    }
    fusedIds = crisisPins?.only
      ? gatedPinnedIds
      : fusedIds && [...fusedIds, ...extras];
    if (keptSetEmpty && fusedIds?.length === 0) {
      baseFilters.push({ ids: { values: [] } });
    }
    const serviceOf = (id: string) => knownKeyOf(id) ?? id;
    const listedServices = new Set(fusedIds?.map(serviceOf));
    const crisisMore = {
      ids: crisisMoreIds,
      listedIds: crisisMoreIds.filter((id) =>
        listedServices.has(serviceOf(id)),
      ),
    };
    const beside = {
      judges,
      ...(crisisIds.length > 0 && { crisisPinned: crisisIds }),
      ...(crisisMoreIds.length > 0 && { crisisMore }),
      ...(crisisRead === null && { crisisPinsFailed: true as const }),
      ...(strongOut.failed && { needListFailed: true as const }),
    };
    if (list && fusedIds !== undefined && !allCopies) {
      const scope: ListScope = {
        index,
        preference,
        lang,
        v2,
        tenantFacets,
        facetGroups,
        filters: baseFilters,
        sort,
        coords,
        orderedByFusion,
        rankingPinnedMode,
      };
      const decided = await this.decideList(scope, {
        ids: fusedIds,
        crisisIds,
        dedupe: dedupeInfo,
        copies: listedCopies.map(([key, ids]) => [key, inTab(ids)]),
        keyOf: (id) => knownKeyOf(id) ?? id,
        foldsPage: options.groupBy === 'service',
        facts: {
          list: listCut?.list,
          cutoff,
          nearby,
          nameClaim: nameClaim && withoutPins(nameClaim),
        },
        tenantId: options.headers['x-tenant-id'],
      });
      return {
        ...this.showList(scope, decided, options, {
          crisisIds,
          crisisMoreIds,
          copiesFailed: dedupeInfo?.degraded,
        }),
        ...beside,
        decided,
      };
    }

    let pinsAtDocumentGrain = false;
    let groupKeyOfDoc: Map<string, string> | undefined;
    const wantsResponsePins = options.withPins === true && !allCopies;
    let responsePins:
      { ids: string[]; groupKeyOfDoc?: Map<string, string> } | undefined;
    if (
      dedupeInfo &&
      fusedIds !== undefined &&
      (allCopies || wantsResponsePins)
    ) {
      const expanded = this.expandToCopies(
        fusedIds,
        dedupeInfo,
        list ? undefined : PINS_PER_GROUP,
      );
      if (allCopies) {
        fusedIds = expanded.ids;
        groupKeyOfDoc = expanded.groupKeyOfDoc;
        pinsAtDocumentGrain = true;
      } else {
        responsePins = expanded;
      }
    } else if (wantsResponsePins && fusedIds !== undefined) {
      responsePins = { ids: fusedIds };
    }

    const serviceIds = fusedIds;
    const listPageSize = limit || 25;
    const listPage =
      list && fusedIds !== undefined
        ? fusedIds.slice((page - 1) * listPageSize, page * listPageSize)
        : undefined;

    let window: { from: number; size: number } | undefined;
    if (
      !list &&
      dedupeInfo &&
      !dedupeInfo.degraded &&
      !pinsAtDocumentGrain &&
      fusedIds !== undefined &&
      fusedIds.length > 0
    ) {
      const info = dedupeInfo;
      const keys = fusedIds.map((id) => info.keyOfDoc.get(id));
      const foldArgs = {
        available: keys.map((key) =>
          key === undefined ? 0 : (info.followersByKey.get(key)?.length ?? 0),
        ),
        limit: limit || 25,
        cap: followerCap,
        pinnedLeaders: gatedPinnedIds.length,
      };
      const plan = planFoldPage({ ...foldArgs, page });
      info.foldTotal = countFoldEntries(foldArgs);
      window = { from: plan.start, size: plan.count };
      info.takeByKey = new Map();
      plan.takes.forEach((take, i) => {
        const key = keys[plan.start + i];
        if (key !== undefined) info.takeByKey?.set(key, take);
      });
      info.windowLeaders = fusedIds.slice(plan.start, plan.start + plan.count);
    }

    const matchedNeeds = [...new Set(options.selectedNeeds ?? [])];
    const request = listPage
      ? this.buildListRequest({
          index,
          preference,
          ids: listPage,
          within: { filters: baseFilters, alsoIds: crisisIds },
        })
      : this.buildHybridQuery({
          index,
          preference,
          queryStr,
          queryVector,
          predicted: predictedTaxonomies,
          filters:
            fusedIds === undefined
              ? this.orIds(baseFilters, crisisIds)
              : baseFilters,
          coords,
          distance: distance ?? 0,
          page,
          limit: limit || 25,
          window,
          aggs,
          pinnedMode:
            !queryStr.trim() && fusedIds !== undefined
              ? 'ignore'
              : rankingPinnedMode,
          sort,
          leadIds: crisisIds,
          extraShould: needShould,
          wordRarity,
          keyword,
          fusedIds,
          orderedByFusion: orderedByFusion && !pinsAtDocumentGrain,
          fusionOnlyOrders: !queryStr.trim(),
          gatedPinnedIds: fusedIds === undefined ? gatedPinnedIds : [],
          selectedNeeds: matchedNeeds,
          v2,
        });

    const facetRequest: SearchRequest | undefined =
      facetAggs && Object.keys(facetAggs).length > 0
        ? {
            index,
            preference,
            size: 0,
            track_total_hits: false,
            query: {
              bool: {
                filter: [
                  ...scopeFilters,
                  ...(pageIds && queryStr.trim()
                    ? [
                        {
                          ids: {
                            values: [
                              ...new Set([
                                ...pageIds,
                                ...pageFollowerIds,
                                ...gatedPinnedIds,
                              ]),
                            ],
                          },
                        },
                      ]
                    : []),
                ],
              },
            },
            aggs: facetAggs,
          }
        : undefined;

    const pinsRequest = responsePins
      ? toPinsRequest(
          this.buildHybridQuery({
            index,
            preference,
            queryStr,
            queryVector,
            predicted: predictedTaxonomies,
            filters: baseFilters,
            coords,
            distance: distance ?? 0,
            page: 1,
            limit: SEARCH_PINS_LIMIT,
            aggs: {},
            pinnedMode: !queryStr.trim() ? 'ignore' : rankingPinnedMode,
            sort,
            leadIds: crisisLineIds,
            extraShould: needShould,
            wordRarity,
            keyword,
            fusedIds: responsePins.ids,
            orderedByFusion: false,
            fusionOnlyOrders: !queryStr.trim(),
            gatedPinnedIds: [],
            selectedNeeds: matchedNeeds,
            v2,
          }),
          v2,
          true,
        )
      : undefined;

    const countRequest = this.needCountRequest(options, {
      index,
      preference,
      filters: baseFilters,
      ids: queryStr.trim() ? serviceIds : undefined,
    });

    return {
      ...beside,
      request,
      countRequest,
      facetRequest,
      ...(listCut && { list: listCut.list }),
      tenantFacets,
      cutoff,
      lang,
      fused: fusedIds !== undefined,
      // The page is in the fused order (pinned query): no sort values to show.
      fusedOrder:
        fusedIds !== undefined && orderedByFusion && !pinsAtDocumentGrain,
      ...(nearby ? { nearby } : {}),
      ...(nameClaim ? { nameClaim } : {}),
      ...(dedupeInfo ? { dedupeInfo } : {}),
      ...(groupKeyOfDoc ? { groupKeyOfDoc } : {}),
      ...(pinsRequest
        ? {
            pinsRequest,
            ...(responsePins?.groupKeyOfDoc
              ? { pinsGroupKeyOfDoc: responsePins.groupKeyOfDoc }
              : {}),
          }
        : {}),
    };
  }

  /** The order of a list that the scores kept, as every page of it reads it. */
  private async decideList(
    scope: ListScope,
    {
      ids,
      crisisIds,
      dedupe,
      copies,
      keyOf,
      foldsPage,
      facts,
      tenantId,
    }: {
      ids: string[];
      crisisIds: string[];
      dedupe: DedupeInfo | undefined;
      copies: [string, string[]][];
      keyOf: (id: string) => string;
      foldsPage: boolean;
      facts: ListFacts;
      tenantId: string;
    },
  ): Promise<DecidedList> {
    const { index, preference } = scope;
    const sort = scope.orderedByFusion
      ? undefined
      : this.buildHybridSort(scope.sort, scope.coords, scope.rankingPinnedMode);
    const crisis = new Set(crisisIds);
    const services =
      foldsPage && sort
        ? [
            ...crisisIds,
            ...(await this.sortIds({
              index,
              preference,
              ids: ids.filter((id) => !crisis.has(id)),
              sort,
            })),
          ]
        : ids;
    const locations =
      !foldsPage && dedupe
        ? await this.locationsOf({
            index,
            preference,
            ids: services,
            info: dedupe,
            crisisIds,
            filters: scope.filters,
            sort,
          })
        : undefined;
    return decidedListFrom({
      ids: services,
      keyOf,
      publicId: (key) => publicGroupKey(tenantId, key),
      followersByKey: dedupe?.followersByKey ?? new Map(),
      copiesByKey: copies,
      locations,
      facts,
    });
  }

  /**
   * The pin grain of a folded search: each kept service becomes its locations
   * (up to `perService`), all under the group key of the service.
   */
  private expandToCopies(
    keptIds: string[],
    info: DedupeInfo,
    perService?: number,
  ): { ids: string[]; groupKeyOfDoc: Map<string, string> } {
    const publicKeys = new Map<string, string>();
    const ids = [
      ...new Set(
        keptIds.flatMap((id) => {
          const key = info.keyOfDoc.get(id);
          if (key === undefined) return [id];
          const expanded = (info.copiesByKey.get(key) ?? [id]).slice(
            0,
            perService,
          );
          const publicKey = info.publicKey(key);
          for (const doc of expanded) publicKeys.set(doc, publicKey);
          return expanded;
        }),
      ),
    ];
    return { ids, groupKeyOfDoc: publicKeys };
  }

  private hybridSourceExcludes() {
    return {
      excludes: SEARCH_SOURCE_EXCLUDES,
    };
  }

  /**
   * Whether the search fuses ranked lists into a kept set (ISS-2766, simple
   * location model 2026-11-23). Every v2 text query fuses, under every sort,
   * with or without coords. Each condition has a reason:
   * - `fuse`: only the ranked search page and its pins fuse.
   * - `v2`: v1 must not change at all.
   * - `rank`: an unranked request has no scores to order.
   * - a query, or a browse with picked needs in a relevance order. That browse
   *   fuses its own order with the need list; its membership does not change.
   * - not a condition: the embedding (a missing vector is a failed vector
   *   list, the other lists still fuse), `coords` and `sort` (the sort only
   *   re-orders the kept set), and the need boost (the need list replaces it).
   */
  private shouldFuse(args: {
    fuse: boolean;
    v2: boolean;
    rank: boolean;
    queryStr: string;
    browsesWithPicks: boolean;
  }): boolean {
    const { fuse, v2, rank, queryStr, browsesWithPicks } = args;
    return (
      fuse && v2 && rank && (queryStr.trim().length > 0 || browsesWithPicks)
    );
  }

  /**
   * The keyword list, the top `RRF_LIST_SIZE` ids, with the same clauses as
   * the main query. Returns undefined, and sends nothing, when the text is
   * empty (a browse with picks) or the query has no lexical clauses. Rejects when the request fails; `fetchFusedOrder`
   * handles that.
   */
  private fetchKeywordList(args: {
    index: string;
    preference: string;
    documentFacts: DocumentFactsReads;
    filters: QueryDslQueryContainer[];
    queryStr: string;
    wordRarity: WordRarity;
    keyword: boolean;
    nameWords?: string[];
    dedupe?: boolean;
    listSize?: number;
  }): Promise<RankedList> | undefined {
    const { filters, queryStr, wordRarity, keyword } = args;
    const lexical =
      keyword && queryStr.trim().length > 0
        ? this.buildLexicalShouldClauses(queryStr, wordRarity, true)
        : [];
    if (lexical.length === 0) return undefined;
    const names = (args.nameWords ?? []).length > 0;
    const typos = names
      ? nameTypoClauses(queryStr, wordRarity?.unknown ?? [])
      : [];
    const query: QueryDslQueryContainer = {
      bool: {
        filter: filters,
        should: [...lexical, ...typos],
        minimum_should_match: 1,
      },
    };
    if (!args.listSize || !names) {
      return this.runRankedList(args, 'hybrid_rrf_keyword', query, names);
    }
    return Promise.all([
      this.runRankedList(args, 'hybrid_rrf_keyword', query),
      this.fetchNameHits(args, query),
    ]).then(([list, nameHits]) => ({ ...list, names: nameHits }));
  }

  /** The name match reads text of the stored document, so a list search asks for its first rows apart. */
  private async fetchNameHits(
    args: {
      index: string;
      preference: string;
      documentFacts: DocumentFactsReads;
      dedupe?: boolean;
    },
    query: QueryDslQueryContainer,
  ): Promise<NameHits> {
    const { index, preference, documentFacts, dedupe } = args;
    try {
      const { names } = await this.runRankedList(
        { index, preference, documentFacts, dedupe },
        'hybrid_rrf_names',
        query,
        true,
      );
      return names!;
    } catch (error) {
      noteDegraded();
      this.logger.warn(`Name read failed: ${(error as Error).message}`);
      return { state: 'failed', hits: [] };
    }
  }

  /** The vector list: cosine similarity to the query vector. Rejects like the keyword list. */
  private fetchVectorList(args: {
    index: string;
    preference: string;
    documentFacts: DocumentFactsReads;
    filters: QueryDslQueryContainer[];
    queryVector: number[];
    dedupe?: boolean;
    listSize?: number;
  }): Promise<RankedList> {
    const { filters, queryVector } = args;
    return this.runRankedList(args, 'hybrid_rrf_vector', {
      script_score: {
        query: { bool: { filter: filters } },
        script: {
          source: "Math.max(0, cosineSimilarity(params.qv, 'embedding'))",
          params: { qv: queryVector },
        },
      },
    });
  }

  /**
   * The taxonomy list. Returns undefined, and sends nothing, when the
   * predicted codes give no boost clauses. Rejects like the keyword list.
   */
  private fetchTaxonomyList(args: {
    index: string;
    preference: string;
    documentFacts: DocumentFactsReads;
    filters: QueryDslQueryContainer[];
    queryStr: string;
    queryVector: number[];
    predicted: PredictedTaxonomy[];
    dedupe?: boolean;
    listSize?: number;
  }): Promise<RankedList> | undefined {
    const { filters, queryStr, queryVector, predicted } = args;
    const taxonomy = this.buildTaxonomyBoostClauses(predicted, queryStr);
    if (taxonomy.length === 0) return undefined;
    // Many services carry the same predicted code and tie on the
    // taxonomy score, so Elasticsearch would break the tie in index
    // order. A tiny cosine term breaks it by meaning instead, as the
    // ranking lab did (live check 2026-11-16: top-10 overlap with the
    // lab order was 0.71 without it).
    return this.runRankedList(args, 'hybrid_rrf_taxonomy', {
      script_score: {
        query: {
          bool: {
            filter: filters,
            should: taxonomy,
            minimum_should_match: 1,
          },
        },
        script: {
          source: `_score + ${RRF_TAXONOMY_TIE_BREAK} * Math.max(0, cosineSimilarity(params.qv, 'embedding'))`,
          params: { qv: queryVector },
        },
      },
    });
  }

  private crisisScope(
    options: HybridSearchOptions,
    coords: number[] | undefined,
  ): { filters: QueryDslQueryContainer[]; served?: QueryDslQueryContainer } {
    const { headers, query: q } = options;
    const organizationName = organizationNameOf(q);
    const filters = SearchUtilsService.buildFilters(
      q.filters,
      undefined,
      q.distance,
      q.age,
      q.geo_type,
      options.body?.geometry,
      q.organization_id,
      options.area,
      'or-within-facet',
      organizationName && {
        name: organizationName,
        lang: headers['accept-language'] || 'en',
      },
    );
    filters.unshift({ term: { tenant_id: headers['x-tenant-id'] } });
    const hardScopeCodes = q.taxonomy ?? [];
    if (hardScopeCodes.length > 0) {
      filters.push(
        this.buildHardTaxonomyScopeFilter(hardScopeCodes, {
          includeChildren: true,
          anyCase: true,
        }),
      );
    }
    const pointSearch =
      coords?.length === 2 &&
      q.geo_type !== 'proximity' &&
      !options.area?.regionIds.length;
    if (!pointSearch) return { filters };
    const [lon, lat] = coords.map(Number);
    return {
      filters,
      served: {
        bool: {
          minimum_should_match: 1,
          should: [
            {
              geo_shape: {
                service_area: {
                  shape: { type: 'point', coordinates: [lon, lat] },
                  relation: 'contains',
                },
              },
            },
            { bool: { must_not: { exists: { field: 'service_area' } } } },
          ],
        },
      },
    };
  }

  private async fetchCrisisPool(args: {
    index: string;
    preference: string;
    documentFacts: DocumentFactsReads;
    filters: QueryDslQueryContainer[];
    served?: QueryDslQueryContainer;
    queryStr: string;
    queryVector: number[] | undefined;
    predicted: PredictedTaxonomy[];
    wordRarity: WordRarity;
    keyword: boolean;
    needs: NeedScore[];
    eligibility?: { values: string[]; unavailable?: boolean };
    gate?: boolean;
    coords: number[] | undefined;
    pool: CrisisPoolSettings;
    browseOrder?: (filters: QueryDslQueryContainer[]) => BrowseOrder;
    dedupe?: boolean;
    keysOut?: Map<string, string>;
    count: number;
  }): Promise<string[] | null> {
    let graded: string[] = [];
    let poolFailed = false;
    try {
      const scopes = args.served ? [args.served, undefined] : [undefined];
      for (const served of scopes) {
        const pool = await this.crisisPoolFor(args, served);
        graded = pool.pins;
        poolFailed = pool.allInvalid;
        if (graded.length > 0 || poolFailed) break;
      }
    } catch (error) {
      poolFailed = true;
      noteDegraded();
      this.logger.warn(`crisis pool failed: ${(error as Error).message}`);
    }
    if (graded.length > 0) {
      this.metrics.recordCrisisPool('graded');
      return graded;
    }
    this.metrics.recordCrisisPool(poolFailed ? 'error' : 'empty_pool');
    return this.fetchCrisisPins(args);
  }

  private async crisisPoolFor(
    args: Parameters<HybridSearchService['fetchCrisisPool']>[0],
    served: QueryDslQueryContainer | undefined,
  ): Promise<{ pins: string[]; allInvalid: boolean }> {
    const filters = [
      ...args.filters,
      ...(served ? [served] : []),
      { range: { [CRISIS_P_FIELD]: { gte: args.pool.cutoff } } },
    ];
    const gated = args.gate
      ? this.fetchPinnedGate({
          index: args.index,
          preference: args.preference,
          queryStr: args.queryStr,
          queryVector: args.queryVector,
          predicted: args.predicted,
          filters,
          wordRarity: args.wordRarity,
          keyword: args.keyword,
          keysOut: args.keysOut ?? new Map(),
          coords: undefined,
          distance: 0,
          v2: true,
          fraction: CRISIS_PINNED_GATE_FRACTION,
        })
      : Promise.resolve({ ids: [] as string[] });
    const fused = await this.fetchFusedOrder({
      ...args,
      filters,
      nearYou: false,
      wantsMeters: false,
      strictDistance: false,
      crisisRequested: false,
      ...(args.browseOrder && { browse: args.browseOrder(filters) }),
    });
    const pool = await this.gradedPoolPins(args, fused);
    const { ids: lifted } = await gated;
    if (lifted.length === 0) return pool;
    const lead = new Set(lifted);
    return {
      pins: [...lifted, ...pool.pins.filter((id) => !lead.has(id))].slice(
        0,
        args.count,
      ),
      allInvalid: false,
    };
  }

  private async dropRepeatedCrisisLines(
    args: {
      index: string;
      preference: string;
      serviceKeys: ReadonlyMap<string, string>;
    },
    ids: string[],
    limit: number,
  ): Promise<string[]> {
    if (ids.length === 0) return ids;
    const kept = (sources: ReadonlyMap<string, unknown>) =>
      dropRepeatedLines(ids, sources, (id) => args.serviceKeys.get(id)).slice(
        0,
        limit,
      );
    try {
      const response = await this.metrics.observeDownstream(
        'elasticsearch',
        'hybrid_crisis_lines',
        () =>
          this.elasticsearchService.search({
            index: args.index,
            preference: args.preference,
            size: ids.length,
            _source: ['phone', 'url'],
            track_total_hits: false,
            query: { bool: { filter: [{ ids: { values: ids } }] } },
          }),
      );
      const sources = new Map(
        response.hits.hits.map((h) => [h._id as string, h._source]),
      );
      return kept(sources);
    } catch (error) {
      this.logger.warn(`crisis line check failed: ${(error as Error).message}`);
      return kept(new Map());
    }
  }

  private async fetchCrisisMore(
    request: SearchRequest,
    { ids, listedIds }: CrisisMoreRead,
    toHit: (hit: EsHit<SearchSource>) => SearchHit,
  ): Promise<CrisisMoreHit[]> {
    return readBesideList('more_crisis_lines', async () => {
      try {
        const data = await this.metrics.observeDownstream(
          'elasticsearch',
          'hybrid_crisis_more',
          () =>
            this.elasticsearchService.search<SearchSource>({
              index: request.index,
              preference: request.preference,
              size: ids.length,
              _source: request._source,
              track_total_hits: false,
              query: {
                bool: {
                  filter: [{ ids: { values: ids } }],
                  should: [
                    {
                      bool: {
                        _name: IN_RESULTS,
                        should: [
                          { ids: { values: listedIds } },
                          ...(request.query ? [request.query] : []),
                        ],
                      },
                    },
                  ],
                },
              },
            }),
        );
        const byId = new Map(
          (data.hits.hits ?? []).map((h) => [
            h._id,
            {
              ...toHit(h as never),
              in_results: (
                (h.matched_queries as string[] | undefined) ?? []
              ).includes(IN_RESULTS),
            },
          ]),
        );
        return ids.flatMap((id) => {
          const hit = byId.get(id);
          return hit ? [hit] : [];
        });
      } catch (error) {
        noteDegraded();
        this.logger.warn(`crisis more failed: ${(error as Error).message}`);
        return [];
      }
    });
  }

  private async gradedPoolPins(
    args: Parameters<HybridSearchService['fetchCrisisPool']>[0],
    fused: Awaited<ReturnType<HybridSearchService['fetchFusedOrder']>>,
  ): Promise<{ pins: string[]; allInvalid: boolean }> {
    if (fused.failed) throw new Error('crisis pool fusion failed');
    const poolIds = fused.ids ?? [];
    const graded = (
      poolIds.length === 0
        ? []
        : await this.gradeCrisisPool(args, poolIds, fused.scores)
    ).slice(0, args.count);
    for (const id of graded) {
      const key = fused.dedupe?.keyOfDoc.get(id);
      if (key !== undefined) args.keysOut?.set(id, key);
    }
    return {
      pins: graded,
      allInvalid: poolIds.length > 0 && graded.length === 0,
    };
  }

  private async gradeCrisisPool(
    args: {
      index: string;
      preference: string;
      pool: CrisisPoolSettings;
    },
    ids: string[],
    scores: ReadonlyMap<string, number> | undefined,
  ): Promise<string[]> {
    const response = await this.metrics.observeDownstream(
      'elasticsearch',
      'hybrid_rrf_crisis_p',
      () =>
        this.elasticsearchService.search({
          index: args.index,
          preference: args.preference,
          size: ids.length,
          _source: [CRISIS_P_FIELD],
          track_total_hits: false,
          query: { bool: { filter: [{ ids: { values: ids } }] } },
        }),
    );
    const crisisPOf = new Map(
      response.hits.hits.map((h) => [
        h._id,
        (h._source as Record<string, unknown> | undefined)?.[CRISIS_P_FIELD],
      ]),
    );
    if (crisisPOf.size < ids.length) noteDegraded();
    return gradePool(
      ids
        .filter((id) => crisisPOf.has(id))
        .map((id) => ({
          id,
          fused: scores?.get(id) ?? 0,
          crisisP: crisisPOf.get(id),
        })),
      args.pool.grade,
    );
  }

  private async fetchCrisisPins(args: {
    index: string;
    preference: string;
    documentFacts: DocumentFactsReads;
    filters: QueryDslQueryContainer[];
    queryVector: number[] | undefined;
    count: number;
    dedupe?: boolean;
    keysOut?: Map<string, string>;
  }): Promise<string[] | null> {
    const { count } = args;
    const crisisFilters = [
      ...args.filters,
      this.buildHardTaxonomyScopeFilter(CRISIS_FALLBACK_TAXONOMY_CODES, {
        includeChildren: true,
      }),
    ];
    const idsFor = async () => {
      const bool: QueryDslQueryContainer = {
        bool: { filter: crisisFilters },
      };
      const list = await this.runRankedList(
        args,
        'hybrid_rrf_crisis',
        args.queryVector
          ? {
              script_score: {
                query: bool,
                script: {
                  source:
                    "Math.max(0, cosineSimilarity(params.qv, 'embedding'))",
                  params: { qv: args.queryVector },
                },
              },
            }
          : bool,
      );
      for (const [id, key] of list.keys ?? []) args.keysOut?.set(id, key);
      return list.ids.slice(0, count);
    };
    try {
      return await idsFor();
    } catch (error) {
      this.logger.warn(`crisis pins failed: ${(error as Error).message}`);
      return null;
    }
  }

  private fetchNeedList(
    args: {
      index: string;
      preference: string;
      documentFacts: DocumentFactsReads;
      dedupe?: boolean;
      cacheNeedList?: boolean;
      strongAreas?: string[][];
      listSize?: number;
    },
    filters: QueryDslQueryContainer[],
    needs: NeedScore[],
  ): Promise<RankedList> {
    return this.runRankedList(
      args,
      'hybrid_rrf_need',
      {
        bool: {
          filter: filters,
          should: this.needRankFeatureClauses(needs, 1).map((clause) => ({
            rank_feature: {
              ...clause.rank_feature!,
              ...(args.listSize && { _name: clause.rank_feature!.field }),
            },
          })),
          minimum_should_match: 1,
        },
      },
      false,
      needs,
    );
  }

  private runRankedList(
    args: {
      index: string;
      preference: string;
      documentFacts: DocumentFactsReads;
      dedupe?: boolean;
      cacheNeedList?: boolean;
      strongAreas?: string[][];
      listSize?: number;
    },
    name: string,
    query: QueryDslQueryContainer,
    names = false,
    needTerms?: NeedScore[],
    sort?: Sort,
  ): Promise<RankedList> {
    if (!needTerms || sort || !args.cacheNeedList) {
      return this.fetchRankedList(args, name, query, names, needTerms, sort);
    }
    return this.cachedNeedList(args, name, query, needTerms);
  }

  /**
   * Need tab calls only. A need list reads no text: its filters and need
   * codes decide it, so it is stored for as long as a cached answer (5
   * minutes) under a hash of the index name, the whole query, the need terms
   * and the need tag cutoffs. A partial list is never stored; a Redis failure
   * is a miss.
   */
  private async cachedNeedList(
    args: {
      index: string;
      preference: string;
      documentFacts: DocumentFactsReads;
      dedupe?: boolean;
      strongAreas?: string[][];
      listSize?: number;
    },
    name: string,
    query: QueryDslQueryContainer,
    needTerms: NeedScore[],
  ): Promise<RankedList> {
    const key = needListCacheKey(
      args.index,
      query,
      args.dedupe === true,
      needTerms,
      args.strongAreas,
      args.listSize,
    );
    const [stored] = await this.requestCacheService.getMany<unknown>([key]);
    const hit = unpackNeedList(stored);
    if (hit) return hit;
    const fresh = await this.fetchRankedList(
      args,
      name,
      query,
      false,
      needTerms,
    );
    if (!fresh.partial) {
      await this.requestCacheService.setMany(
        { [key]: packNeedList(fresh) },
        NEED_LIST_TTL_MS,
      );
    }
    return fresh;
  }

  private async fetchRankedList(
    args: {
      index: string;
      preference: string;
      documentFacts: DocumentFactsReads;
      dedupe?: boolean;
      strongAreas?: string[][];
      listSize?: number;
    },
    name: string,
    query: QueryDslQueryContainer,
    names = false,
    needTerms?: NeedScore[],
    sort?: Sort,
  ): Promise<RankedList> {
    const dedupe = args.dedupe === true;
    const listSize = args.listSize ?? RRF_LIST_SIZE;
    const keyed = dedupe || names;
    const boosts = new Map(
      (needTerms ? this.needRankFeatureClauses(needTerms, 1) : []).map(
        ({ rank_feature: clause }) => [clause!.field, clause!.boost!],
      ),
    );
    const source = keyed
      ? needTerms
        ? { includes: [...NEED_LIST_SOURCE.includes, ...SERVICE_KEY_SOURCE] }
        : names
          ? [...NAME_SOURCE, ...SERVICE_KEY_SOURCE]
          : SERVICE_KEY_SOURCE
      : needTerms
        ? NEED_LIST_SOURCE
        : names
          ? NAME_SOURCE
          : false;
    return this.metrics
      .observeDownstream('elasticsearch', name, () =>
        this.elasticsearchService.search({
          index: args.index,
          preference: args.preference,
          size: listSize,
          ...(args.listSize
            ? {
                ...docValuesOnly(JUDGE_ROW_FIELDS),
                seq_no_primary_term: true,
                ...(needTerms && { include_named_queries_score: true }),
              }
            : { _source: source }),
          track_total_hits: false,
          query,
          ...(sort && { sort }),
        }),
      )
      .then(async (response) => {
        const itemWeights = new Map<string, number>();
        const strong: string[] = [];
        const labelled: string[] = [];
        const markNeeds = markNeedsOf(needTerms ?? []);
        const opened = args.listSize
          ? await this.withFacts(args, response.hits.hits)
          : undefined;
        const read = opened ?? response.hits.hits;
        const lost = response.hits.hits.length - read.length;
        const hits = read.filter((h) => {
          if (!needTerms) return true;
          if (h._id === undefined) return false;
          const tags = (
            args.listSize ? tagWeightsOf(h, boosts) : h._source
          ) as NeedTagSource;
          const multiplier = needTagMultiplier(tags, needTerms);
          if (hasLabelWeight(tags, markNeeds)) labelled.push(h._id);
          if (multiplier > 0) itemWeights.set(h._id, multiplier);
          if (
            hasLabelWeightInEachArea(tags, needTerms, args.strongAreas ?? [])
          ) {
            strong.push(h._id);
          }
          return multiplier > 0;
        });
        if (
          needTerms &&
          !args.listSize &&
          response.hits.hits.length > 0 &&
          response.hits.hits.every((h) => h._source === undefined)
        ) {
          this.logger.warn(
            'RRF need list: no hit carried need weights in _source; need votes dropped',
          );
        }
        const partial = isPartialElasticsearchResult(response);
        if (partial) noteDegraded();
        const kept = new Set(hits.map((h) => h._id));
        const openedHits = opened?.filter((h) => kept.has(h._id));
        const facts =
          openedHits && new Map(openedHits.map((h) => [h._id, h.facts]));
        const keys = keysOf(facts);
        if (keyed && !args.listSize) {
          for (const h of hits) {
            if (h._id !== undefined)
              keys.set(h._id, serviceKeyOf(h._id, h._source));
          }
        }
        return {
          ...(needTerms && { itemWeights, strong, labelled }),
          ...(keyed && { keys }),
          ...(facts && { facts }),
          ...(openedHits && {
            rows: new Map(
              openedHits.map((h) => [
                h._id,
                {
                  service: docValueOf(h, SERVICE_NAME_FIELD),
                  org: docValueOf(h, ORG_NAME_FIELD),
                  orgId: docValueOf(h, ORG_ID_FIELD),
                },
              ]),
            ),
          }),
          ids: hits
            .map((h) => h._id)
            .filter((id): id is string => id !== undefined),
          // Raw score of the first hit: the weak-match judge (ISS-2796).
          top: response.hits.hits[0]?._score ?? 0,
          ...scoredHits(read, listSize - lost, partial),
          partial,
          // A timeout inside ES is a 200 with partial hits: not "no org named".
          ...(names && {
            names: {
              state:
                response.timed_out || (response._shards?.failed ?? 0) > 0
                  ? ('failed' as const)
                  : ('ok' as const),
              hits: response.hits.hits.flatMap((h) =>
                h._id === undefined ? [] : [nameHit(h._id, h._source)],
              ),
              keys,
            },
          }),
        };
      });
  }

  /**
   * Gives each hit what the lists need and no doc value holds: its `_id`, the
   * service key (its summary) and the eligibility card. It is stored per
   * version of the document, so only an unknown version opens the document. A
   * hit whose document changed since the read is left out.
   */
  private async withFacts<T extends EsHit<unknown>>(
    args: { documentFacts: DocumentFactsReads },
    hits: T[],
  ): Promise<HitWithFacts<T>[]> {
    const rows = hits.flatMap((hit) => {
      const id = docValueOf(hit, 'id');
      return id === undefined
        ? []
        : [{ hit, id, cacheKey: documentFactsCacheKey(hit, id) }];
    });
    const found = await args.documentFacts.of(rows);
    if (found.includes(undefined)) noteDegraded();
    return rows.flatMap(({ hit }, i) => {
      const facts = found[i];
      return facts ? [{ ...hit, _id: facts.docId, facts }] : [];
    });
  }

  private documentFactsReads(index: string, preference: string) {
    return new DocumentFactsReads({
      stored: (keys) => this.requestCacheService.getMany<DocumentFacts>(keys),
      open: (ids) => this.readFacts({ index, preference }, ids),
      keep: (entries) =>
        this.requestCacheService.setMany(entries, DOCUMENT_FACTS_TTL_MS),
    });
  }

  /** The facts of each document, by its `id` field. */
  private async readFacts(
    args: { index: string; preference: string },
    ids: string[],
  ): Promise<Map<string, DocumentFacts>> {
    if (ids.length === 0) return new Map();
    const response = await this.metrics.observeDownstream(
      'elasticsearch',
      'hybrid_document_facts',
      () =>
        this.elasticsearchService.search<EligibilityFields & { id: string }>({
          index: args.index,
          preference: args.preference,
          size: ids.length,
          _source: ['id', ...SERVICE_KEY_SOURCE, ...ELIGIBILITY_SOURCE_FIELDS],
          track_total_hits: false,
          query: { bool: { filter: [{ terms: { id: ids } }] } },
        }),
    );
    if (isPartialElasticsearchResult(response)) {
      throw new Error('partial document facts read');
    }
    return new Map(
      response.hits.hits.map((hit) => {
        const { id, elig_status, elig_restrictions } = hit._source!;
        const docId = hit._id as string;
        return [
          id,
          {
            docId,
            key: serviceKeyOf(docId, hit._source),
            elig_status,
            elig_restrictions,
          },
        ];
      }),
    );
  }

  private async fetchKindMiles(args: {
    index: string;
    preference: string;
    filters: QueryDslQueryContainer[];
    queryStr: string;
    wordRarity: WordRarity;
    keyword: boolean;
    needs: NeedScore[];
    coords: number[] | undefined;
    nearYou: boolean;
    dedupe?: boolean;
    outlines?: ReachGeometry[];
    sortByOutline?: boolean;
  }): Promise<number[] | undefined> {
    const { filters, outlines, keyword, queryStr } = args;
    try {
      const point =
        args.nearYou && args.coords?.length === 2
          ? ([args.coords[0], args.coords[1]] as const)
          : undefined;
      const from =
        point ??
        (args.dedupe && outlines ? outlineCentre(outlines) : undefined);
      if (!from || args.sortByOutline) return undefined;
      const needs = args.needs.filter((n) => n.tier !== 'urgency');
      const kind =
        needs.length > 0
          ? this.needRankFeatureClauses(needs, 1)
          : keyword && queryStr.trim().length > 0
            ? this.buildLexicalShouldClauses(queryStr, args.wordRarity, true)
            : [];
      const read = async (size: number) => {
        const response = await this.metrics.observeDownstream(
          'elasticsearch',
          'hybrid_kind_miles',
          () =>
            this.elasticsearchService.search({
              index: args.index,
              preference: args.preference,
              size,
              _source: [...SERVICE_KEY_SOURCE, 'location.point'],
              track_total_hits: false,
              query: {
                bool: {
                  filter: [...filters, { exists: { field: 'location.point' } }],
                  ...(kind.length > 0 && {
                    should: kind,
                    minimum_should_match: 1,
                  }),
                },
              },
              sort: [SearchUtilsService.getGeoDistanceSort([...from])],
            }),
        );
        if (isPartialElasticsearchResult(response)) {
          throw new Error('partial response');
        }
        const nearest = new Map<string, number>();
        for (const hit of response.hits.hits) {
          const lonLat = lonLatOf(
            (hit._source as { location?: { point?: unknown } } | undefined)
              ?.location?.point,
          );
          if (hit._id === undefined || !lonLat) continue;
          const miles = point
            ? Number(hit.sort?.[0]) / METERS_PER_MILE
            : milesToOutlines(lonLat, outlines!);
          const key = serviceKeyOf(hit._id, hit._source);
          const known = nearest.get(key);
          if (
            Number.isFinite(miles) &&
            (known === undefined || miles < known)
          ) {
            nearest.set(key, miles);
          }
        }
        return {
          miles: [...nearest.values()],
          full: response.hits.hits.length === size,
        };
      };
      let found = await read(KIND_LOCATIONS);
      if (found.full && found.miles.length < KIND_COUNT) {
        found = await read(KIND_LOCATIONS_MANY_SITES);
      }
      return found.miles.length > 0 ? found.miles : undefined;
    } catch (error) {
      noteDegraded();
      this.logger.warn(
        `Kind distance failed, using the ranked services: ${(error as Error).message}`,
      );
      return undefined;
    }
  }

  /**
   * Ranked lists (keyword, vector, taxonomy, and a need list when needs are
   * active), each the top `RRF_LIST_SIZE` ids, fused by reciprocal rank. The
   * fused top `RRF_LIST_SIZE` ids are the kept set. A failed list is logged
   * and the surviving lists fuse; no query vector counts as a failed vector
   * list. Judges (ISS-2796) come back only when the keyword and the vector
   * list both succeeded. With `nearYou`, a proximity list (`runProximityList`)
   * re-orders the kept set at `RRF_PROXIMITY_RELEVANCE_WEIGHT`; membership never
   * changes, and a failed or empty proximity list keeps the relevance order.
   * `pinned_resources_mode` `boost` (+5 constant) and the priority function
   * are not in the lists. Mode `top` still works: its sort tiers come before
   * `_score`. `earlyLists` holds the keyword, vector and taxonomy lists when
   * stage 1 already started them; then this method sends only the need list.
   * Otherwise it sends all of them through the same list methods.
   * Plain `search`, not `msearch`: the read-only Elasticsearch guard rejects
   * `_msearch`. Never rejects: when every list failed (or the fusion is
   * empty) the search keeps today's summed ranking.
   */
  private async fetchFusedOrder(args: {
    index: string;
    preference: string;
    documentFacts: DocumentFactsReads;
    filters: QueryDslQueryContainer[];
    queryStr: string;
    queryVector: number[] | undefined;
    predicted: PredictedTaxonomy[];
    wordRarity: WordRarity;
    keyword: boolean;
    needs: NeedScore[];
    nameWords?: string[];
    nameWordsWithPlace?: string[];
    eligibility?: { values: string[]; unavailable?: boolean };
    earlyLists?: EarlyLists;
    coords: number[] | undefined;
    nearYou: boolean;
    dedupe?: boolean;
    bestFirst?: boolean;
    list?: ResultList;
    listSize?: number;
    distance?: number;
    outlines?: ReachGeometry[];
    outlineBandMiles?: number;
    sortByOutline?: boolean;
    wantsMeters: boolean;
    strictDistance: boolean;
    fusionPlanFor?: HybridSearchOptions['fusionPlanFor'];
    rankTrace?: RankTrace;
    crisisRequested: boolean;
    browse?: BrowseOrder;
    strongOut?: { ids?: string[]; failed?: true };
    cacheNeedList?: boolean;
    strongAreas?: string[][];
    batch?: BatchSeat;
    narrowFilters?: () => QueryDslQueryContainer[] | undefined;
  }): Promise<{
    plan?: FusionPlan;
    ids?: string[];
    claimIds?: string[];
    judges?: Judges;
    names: NameHits;
    dedupe?: RankedDedupe;
    meters?: ReadonlyMap<string, number>;
    scores?: ReadonlyMap<string, number>;
    failed?: true;
    listCut?: ListCut;
  }> {
    const { filters, needs, earlyLists, queryVector } = args;
    let names: NameHits = { state: 'failed', hits: [] };

    try {
      const keyword = earlyLists
        ? earlyLists.keyword
        : this.fetchKeywordList(args);
      const vector = earlyLists
        ? earlyLists.vector
        : queryVector
          ? this.fetchVectorList({ ...args, queryVector })
          : undefined;
      const taxonomy = earlyLists
        ? earlyLists.taxonomy
        : queryVector
          ? this.fetchTaxonomyList({ ...args, queryVector })
          : undefined;
      const need =
        needs.length > 0 ? this.fetchNeedList(args, filters, needs) : undefined;
      const kindMiles = this.fusionHybridEnabled
        ? this.fetchKindMiles(args)
        : undefined;

      const base = args.browse
        ? this.runRankedList(
            args,
            'hybrid_rrf_browse',
            args.browse.query,
            false,
            undefined,
            args.browse.sort,
          )
        : undefined;

      const [keywordRes, vectorRes, taxonomyRes, needRes, baseRes] =
        await Promise.allSettled([keyword, vector, taxonomy, need, base]);
      const failed = (name: RankListName, res: PromiseRejectedResult) => {
        args.rankTrace?.listFailed(name);
        noteDegraded();
        this.logger.warn(
          `RRF ${name} list failed: ${(res.reason as Error)?.message}`,
        );
      };
      if (keywordRes.status === 'rejected') failed('keyword', keywordRes);
      if (vectorRes.status === 'rejected') failed('vector', vectorRes);
      if (taxonomyRes.status === 'rejected') failed('taxonomy', taxonomyRes);
      if (needRes.status === 'rejected') failed('need', needRes);
      if (baseRes.status === 'rejected') failed('browse', baseRes);
      // `undefined` from the vector promise: no embedding, so no vector list.
      const vectorList =
        vectorRes.status === 'fulfilled' ? vectorRes.value : undefined;
      if (
        !args.browse &&
        vectorRes.status === 'fulfilled' &&
        vectorList === undefined
      ) {
        args.rankTrace?.listFailed('vector');
        this.logger.warn('RRF vector list skipped: no query vector');
      }
      const valueOf = (res: PromiseSettledResult<RankedList | undefined>) =>
        res.status === 'fulfilled' ? res.value : undefined;
      const keywordList = valueOf(keywordRes);
      if (keywordRes.status === 'fulfilled') {
        names = keywordList?.names ?? { state: 'skipped', hits: [] };
      }
      const rawTaxonomyList = valueOf(taxonomyRes);
      const rawNeedList = valueOf(needRes);
      const eligibilityById = await this.eligibilityWeightsFor(
        args,
        [...(rawTaxonomyList?.ids ?? []), ...(rawNeedList?.ids ?? [])],
        args.listSize
          ? new Map([
              ...(rawTaxonomyList?.facts ?? []),
              ...(rawNeedList?.facts ?? []),
            ])
          : undefined,
      );
      const taxonomyList = this.withEligibilityWeights(
        rawTaxonomyList,
        eligibilityById,
      );
      const needList = this.withEligibilityWeights(
        rawNeedList,
        eligibilityById,
      );
      if (args.strongOut) {
        args.strongOut.ids = strongIdsOf(rawNeedList);
        if (!rawNeedList || rawNeedList.partial || !rawNeedList.strong) {
          args.strongOut.failed = true;
          noteDegraded();
        }
      }

      // Judges only when the keyword and the vector list both fully succeeded. No
      // lexical clause sends no keyword list: that is a success with top 0.
      const judges: Judges | undefined =
        keywordRes.status === 'fulfilled' &&
        !keywordList?.partial &&
        vectorList !== undefined &&
        !vectorList.partial
          ? {
              keyword_top: keywordList?.top ?? 0,
              vector_top: vectorList.top,
            }
          : undefined;

      const plan = args.fusionPlanFor?.(
        args.keyword ? judges : undefined,
        args.crisisRequested,
      );
      const textWeight = plan?.textWeight ?? 1;
      const meaningWeight = plan?.meaningWeight ?? textWeight;
      const nameLiftWeight =
        plan?.nameLiftWeight ?? RRF_SERVICE_NAME_LIST_WEIGHT * textWeight;

      // Order: browse, keyword, vector, taxonomy, need. The weights follow the lists.
      const lists: string[][] = [];
      const weights: number[] = [];
      const itemWeights: (ReadonlyMap<string, number> | undefined)[] = [];
      const tieScores: (ReadonlyMap<string, number> | undefined)[] = [];
      const rankedLists: RankedList[] = [];
      const listNames: RankListName[] = [];
      for (const [name, list, weight] of [
        ['browse', valueOf(baseRes), 1],
        ['keyword', keywordList, textWeight],
        ['vector', vectorList, meaningWeight],
        ['taxonomy', taxonomyList, meaningWeight],
        ['need', needList, plan?.needWeight ?? needListWeightOf(needs)],
      ] as const) {
        if (list === undefined) continue;
        lists.push(list.ids);
        weights.push(weight);
        itemWeights.push(list.itemWeights);
        tieScores.push(
          plan?.tieAwareNeeds && list === needList ? list.scores : undefined,
        );
        rankedLists.push(list);
        listNames.push(name);
      }
      if (lists.length === 0) {
        this.logger.warn('RRF every list failed, using summed ranking');
        return { names, failed: true as const };
      }
      const rawLift = args.nameWords?.length
        ? serviceLift(args.nameWords, names)
        : [];
      const clearNeeds = nameLiftNeedsOf(
        needs.some((n) => n.picked)
          ? []
          : needs.filter((n) => n.tier === 'tier1' || n.tier === 'tier2'),
      );
      const needWeightsById = new Map(
        names.hits.map((h) => [h.id, h.need_weights]),
      );
      const nameLift = liftMatchingNeed(
        rawLift,
        clearNeeds.length > 0
          ? (id) => serviceKeepsNameLift(needWeightsById.get(id), clearNeeds)
          : undefined,
      );
      if (args.dedupe) {
        const judgeFailed = [keywordRes, vectorRes, taxonomyRes, needRes].some(
          (res) => res.status === 'rejected' || res.value?.partial,
        );
        const cuts = args.list && plan?.cut !== 'never';
        if (cuts && (judgeFailed || !vectorList)) noteDegraded();
        const closeness = cuts && !judgeFailed ? vectorList : undefined;
        const fused = await this.fuseByService({
          cutsBy: closeness && {
            closeness,
            taxonomy: taxonomyList,
            keyword: keywordList,
            need: needList,
            held:
              clearNeeds.length > 0
                ? []
                : this.namedOrgRows(args, names, rankedLists),
          },
          args,
          listNames,
          nameLift,
          filters,
          lists,
          weights,
          nameLiftWeight,
          itemWeights,
          tieScores,
          rankedLists,
          distance: args.distance,
          outlines: args.outlines,
          outlineBandMiles: args.outlineBandMiles ?? 0,
          needIds: needList?.ids,
          kindMiles: await kindMiles,
        });
        return { ...fused, judges, names, plan };
      }
      const lift = nameLift;
      const liftedLists = lift.length > 0 ? [...lists, lift] : lists;
      const liftedWeights =
        lift.length > 0 ? [...weights, nameLiftWeight] : weights;
      const liftedItemWeights =
        lift.length > 0 ? [...itemWeights, undefined] : itemWeights;
      const liftedTieScores =
        lift.length > 0 ? [...tieScores, undefined] : tieScores;
      const liftedNames: RankListName[] =
        lift.length > 0 ? [...listNames, 'name_lift'] : listNames;
      const fuseKeptScored = (
        ls: string[][],
        ws: number[],
        iw: typeof itemWeights,
        ts: typeof tieScores,
        fuse = reciprocalRankFusionScored,
      ) => fuse(ls, RRF_K, ws, iw, ts).slice(0, RRF_LIST_SIZE);
      const fuseKept = (
        ls: string[][],
        ws: number[],
        iw: typeof itemWeights,
        ts: typeof tieScores,
      ) => fuseKeptScored(ls, ws, iw, ts).map((e) => e.id);
      const keptScored = fuseKeptScored(
        liftedLists,
        liftedWeights,
        liftedItemWeights,
        liftedTieScores,
        args.rankTrace?.fusion(liftedNames),
      );
      const kept = keptScored.map((e) => e.id);
      if (kept.length === 0) return { judges, names, plan };

      let ordered = kept;
      if (args.sortByOutline && args.outlines) {
        try {
          const miles = await this.fetchOutlineMiles(
            args,
            filters,
            kept,
            args.outlines,
          );
          ordered = orderByRegionDistance({ order: kept, miles });
          this.traceOutline(args.rankTrace, miles);
        } catch (error) {
          noteDegraded();
          this.logger.warn(
            `RRF outline distance failed, using relevance fusion: ${(error as Error).message}`,
          );
        }
      }
      let meters: ReadonlyMap<string, number> | undefined;
      let claimOrder =
        lift.length > 0
          ? fuseKept(lists, weights, itemWeights, tieScores)
          : undefined;
      if ((args.nearYou || args.wantsMeters) && args.coords?.length === 2) {
        const proximity = await this.runProximityList(
          args,
          filters,
          kept,
          args.coords,
          args.strictDistance,
        ).catch((error: Error) => {
          noteDegraded();
          this.logger.warn(
            `RRF proximity list failed, using relevance fusion: ${error.message}`,
          );
          return undefined;
        });
        if (proximity !== undefined) {
          meters = new Map(proximity.map((p) => [p.id, p.meters]));
        }
        if (args.nearYou && proximity !== undefined && proximity.length > 0) {
          if (this.fusionHybridEnabled) {
            const milesById = new Map<string, number>(
              proximity.map((p) => [p.id, p.meters / METERS_PER_MILE]),
            );
            const nearKind = await kindMiles;
            const needKeys = new Set(needList?.ids ?? []);
            const nearer = (
              scored: { id: string; score: number }[],
              rankTrace?: RankTrace,
            ) => {
              rankTrace?.place(
                'distance',
                scored.map((e) => e.id),
              );
              return orderByDistanceScore({
                order: scored.map((e) => e.id),
                relevance: new Map<string, number>(
                  scored.map((e) => [e.id, e.score]),
                ),
                miles: milesById,
                kindMiles: nearKind,
                needKeys,
                explain: rankTrace && ((id, why) => rankTrace.measure(id, why)),
              });
            };
            ordered = nearer(keptScored, args.rankTrace);
            claimOrder =
              claimOrder &&
              nearer(fuseKeptScored(lists, weights, itemWeights, tieScores));
          } else {
            const proximityIds = proximity.map((p) => p.id);
            const nearer = (
              ls: string[][],
              ws: number[],
              iw: typeof itemWeights,
              ts: typeof tieScores,
              pool: string[],
              fuse = reciprocalRankFusionScored,
            ) => {
              const inPool = new Set(pool);
              return fuse(
                [...ls, proximityIds],
                RRF_K,
                [...ws, RRF_PROXIMITY_RELEVANCE_WEIGHT],
                [...iw, undefined],
                [...ts, undefined],
              )
                .map((e) => e.id)
                .filter((id) => inPool.has(id));
            };
            ordered = nearer(
              liftedLists,
              liftedWeights,
              liftedItemWeights,
              liftedTieScores,
              kept,
              args.rankTrace?.fusion([...liftedNames, 'proximity']),
            );
            claimOrder =
              claimOrder &&
              nearer(lists, weights, itemWeights, tieScores, claimOrder);
          }
        }
      }
      return {
        ids: ordered,
        claimIds: claimOrder,
        judges,
        names,
        ...(args.wantsMeters && meters && { meters }),
        scores: new Map(keptScored.map((e) => [e.id, e.score])),
        plan,
      };
    } catch (error) {
      noteDegraded();
      this.logger.warn(
        `RRF lists failed, using summed ranking: ${(error as Error).message}`,
      );
      return { names: { state: 'failed', hits: [] }, failed: true as const };
    }
  }

  private traceOutline(
    rankTrace: RankTrace | undefined,
    miles: ReadonlyMap<string, number | undefined>,
  ): void {
    if (!rankTrace) return;
    rankTrace.place('region_outline', [...miles.keys()]);
    for (const [key, away] of miles) {
      if (away !== undefined) rankTrace.measure(key, { miles: away });
    }
  }

  /** The hits of an organization that the search text names. */
  private namedOrgRows(
    args: {
      nameWords?: string[];
      nameWordsWithPlace?: string[];
      wordRarity: WordRarity;
    },
    names: NameHits,
    lists: RankedList[],
  ): string[] {
    const words = args.nameWords ?? [];
    if (words.length === 0) return [];
    const claim = claimName({
      words,
      wordsWithPlace: args.nameWordsWithPlace,
      list: names,
      unknownWords: args.wordRarity?.unknown ?? null,
      fusedIds: undefined,
    });
    const claimed = new Set(claim.org_ids);
    const typed = claim.named?.typed ?? [];
    if (claimed.size === 0) return [];
    return lists.flatMap(({ rows }) =>
      [...(rows ?? [])]
        .filter(
          ([, { org = '', orgId = '' }]) =>
            claimed.has(orgId) || holdsAllWords(typed, org),
        )
        .map(([id]) => id),
    );
  }

  /**
   * The services of one list. A need list keeps the cut of the whole list, so
   * it holds no service that the whole list does not hold.
   */
  private async cutToList(
    args: { list?: ResultList; batch?: BatchSeat },
    order: string[],
    cutsBy: CutInput | undefined,
    keys: ReadonlyMap<string, string>,
  ): Promise<ListCut | undefined> {
    const { list, batch } = args;
    if (batch && batch.party !== MAIN_PARTY) return batch.batch.cut.read();
    const cut = (): ListCut | undefined => {
      if (!list || !cutsBy) return undefined;
      const services = (ids: readonly string[] = []) =>
        new Set(toServiceList(ids, keys));
      const input = {
        order,
        scores: serviceScores({
          keys: order,
          closeness: bestPerService(cutsBy.closeness, keys),
          marked: {
            need: services(cutsBy.need?.labelled),
            topic: services(cutsBy.taxonomy?.ids),
            word: services(cutsBy.keyword?.ids),
          },
        }),
        held: services(cutsBy.held),
      };
      return {
        list,
        keys: new Set(cutTo(list, input)),
        best: new Set(cutTo('best', input)),
        examined: order.length,
      };
    };
    const decided = cut();
    batch?.batch.cut.settle(decided);
    return decided;
  }

  private async fuseByService(input: {
    cutsBy?: CutInput;
    listNames: RankListName[];
    nameLift: string[];
    nameLiftWeight: number;
    args: {
      index: string;
      preference: string;
      documentFacts: DocumentFactsReads;
      list?: ResultList;
      coords: number[] | undefined;
      nearYou: boolean;
      strictDistance: boolean;
      bestFirst?: boolean;
      sortByOutline?: boolean;
      wantsMeters: boolean;
      batch?: BatchSeat;
      narrowFilters?: () => QueryDslQueryContainer[] | undefined;
      rankTrace?: RankTrace;
    };
    filters: QueryDslQueryContainer[];
    lists: string[][];
    weights: number[];
    itemWeights: (ReadonlyMap<string, number> | undefined)[];
    tieScores: (ReadonlyMap<string, number> | undefined)[];
    rankedLists: RankedList[];
    distance: number | undefined;
    outlines?: ReachGeometry[];
    outlineBandMiles?: number;
    needIds?: string[];
    kindMiles?: number[];
  }): Promise<{
    ids?: string[];
    dedupe?: RankedDedupe;
    scores?: ReadonlyMap<string, number>;
    meters?: ReadonlyMap<string, number>;
    listCut?: ListCut;
  }> {
    const {
      cutsBy,
      args,
      filters,
      lists,
      weights,
      itemWeights,
      tieScores,
      rankedLists,
      distance,
      listNames,
      nameLift,
      nameLiftWeight,
      outlines,
      outlineBandMiles,
      needIds,
      kindMiles,
    } = input;
    const coords = args.coords?.length === 2 ? args.coords : undefined;

    const listedOrder = reciprocalRankFusion(
      lists,
      RRF_K,
      weights,
      itemWeights,
    );
    const docRank = new Map(listedOrder.map((id, i) => [id, i]));
    const keys = new Map<string, string>();
    for (const list of rankedLists) {
      for (const [id, key] of list.keys ?? []) keys.set(id, key);
    }
    const keyOf = (id: string) => keys.get(id) ?? id;
    const liftActive = nameLift.length > 0;
    const serviceLists = [
      ...lists.map((ids) => toServiceList(ids, keys)),
      ...(liftActive ? [toServiceList(nameLift, keys)] : []),
    ];
    const fuseWeights = liftActive ? [...weights, nameLiftWeight] : weights;
    const serviceItemWeights = [
      ...lists.map((ids, i) => toServiceItemWeights(ids, keys, itemWeights[i])),
      ...(liftActive ? [undefined] : []),
    ];
    const serviceTieScores = [
      ...lists.map((ids, i) => toServiceItemWeights(ids, keys, tieScores[i])),
      ...(liftActive ? [undefined] : []),
    ];
    const serviceNames: RankListName[] = liftActive
      ? [...listNames, 'name_lift']
      : listNames;
    const { rankTrace } = args;
    const fuseServices =
      rankTrace?.fusion(serviceNames) ?? reciprocalRankFusionScored;
    const scored = fuseServices(
      serviceLists,
      RRF_K,
      fuseWeights,
      serviceItemWeights,
      serviceTieScores,
    );
    const order = scored.map((e) => e.id);
    const listCut = await this.cutToList(args, order, cutsBy, keys);
    const keptKeys = listCut
      ? order.filter((key) => listCut.keys.has(key))
      : order.slice(0, CUT_TABLE.uncut.stopsAt);
    if (keptKeys.length === 0) return { listCut };
    const scoreOfKey = new Map(scored.map((e) => [e.id, e.score]));
    const inKept = new Set(keptKeys);

    const seenByKey = new Map<string, string[]>();
    for (const id of listedOrder) {
      const key = keyOf(id);
      if (!inKept.has(key)) continue;
      const seen = seenByKey.get(key);
      if (seen) seen.push(id);
      else seenByKey.set(key, [id]);
    }

    let copies: Map<string, ServiceCopies> | undefined;
    try {
      const seenDocIds = keptKeys.flatMap((key) => seenByKey.get(key) ?? []);
      copies = await this.fetchServiceCopies(
        args,
        filters,
        seenDocIds,
        coords,
        outlines,
        args.list && namesOf(rankedLists, seenDocIds),
      );
      if (keptKeys.some((key) => !copies!.has(key))) {
        throw new Error('a kept service has no copy');
      }
    } catch (error) {
      this.logger.warn(
        `RRF copies failed or incomplete, using seen copies: ${(error as Error).message}`,
      );
      noteDegraded();
      copies = undefined;
    }

    const needKeys = new Set(toServiceList(needIds ?? [], keys));
    const cutShare = listCut
      ? lowestShareKept(
          order.slice(0, CUT_TABLE.uncut.stopsAt),
          scoreOfKey,
          listCut.best,
        )
      : 0;
    let arrange = (part: string[]): string[] => part;
    if (args.nearYou && coords) {
      if (this.fusionHybridEnabled) {
        try {
          const milesByKey = await this.milesByKey({
            args,
            filters,
            coords,
            keptKeys,
            seenByKey,
            keys,
            copies,
          });
          arrange = (part) => {
            rankTrace?.place('distance', part);
            return orderByDistanceScore({
              order: part,
              relevance: scoreOfKey,
              miles: milesByKey,
              kindMiles,
              cutShare,
              needKeys,
              explain: rankTrace && ((key, why) => rankTrace.measure(key, why)),
            });
          };
        } catch (error) {
          this.logger.warn(
            `Distance score failed, using relevance fusion: ${(error as Error).message}`,
          );
          noteDegraded();
        }
      } else {
        let proximity: string[] = [];
        try {
          if (copies) {
            const position = new Map(keptKeys.map((key, i) => [key, i]));
            proximity = keptKeys
              .filter((key) => copies!.get(key)?.nearestWithPoint !== undefined)
              .sort(
                (x, y) =>
                  copies!.get(x)!.nearestMeters! -
                    copies!.get(y)!.nearestMeters! ||
                  position.get(x)! - position.get(y)!,
              );
          } else {
            const pool = keptKeys.flatMap((key) => seenByKey.get(key) ?? []);
            proximity = toServiceList(
              (
                await this.runProximityList(
                  args,
                  filters,
                  pool,
                  coords,
                  args.strictDistance,
                )
              ).map((p) => p.id),
              keys,
            );
          }
        } catch (error) {
          this.logger.warn(
            `RRF proximity list failed, using relevance fusion: ${(error as Error).message}`,
          );
          noteDegraded();
        }
        if (proximity.length > 0) {
          const fuseNear =
            rankTrace?.fusion([...serviceNames, 'proximity']) ??
            reciprocalRankFusionScored;
          const nearer = fuseNear(
            [...serviceLists, proximity],
            RRF_K,
            [...fuseWeights, RRF_PROXIMITY_RELEVANCE_WEIGHT],
            [...serviceItemWeights, undefined],
            [...serviceTieScores, undefined],
          ).map((e) => e.id);
          arrange = (part) => {
            const members = new Set(part);
            return nearer.filter((key) => members.has(key));
          };
        }
      }
    }

    if (outlines && copies) {
      const found = copies;
      const regionMiles = new Map(
        keptKeys.map((key) => [key, found.get(key)?.nearestOutlineMiles]),
      );
      const near = arrange;
      this.traceOutline(rankTrace, regionMiles);
      arrange = (part) =>
        args.sortByOutline
          ? orderByRegionDistance({ order: near(part), miles: regionMiles })
          : this.fusionHybridEnabled
            ? orderByRegionHybrid({
                order: near(part),
                relevance: scoreOfKey,
                miles: regionMiles,
                bandMiles: outlineBandMiles ?? 0,
                kindMiles,
                cutShare,
                needKeys,
              })
            : orderByRegion({
                order: near(part),
                relevance: scoreOfKey,
                miles: regionMiles,
                bandMiles: outlineBandMiles ?? 0,
                weight: REGION_PROXIMITY_WEIGHT,
                k: RRF_K,
              });
    }
    const opensWithBest = (key: string) =>
      !args.bestFirst || !listCut || listCut.best.has(key);
    const afterBest = keptKeys.filter((key) => !opensWithBest(key));
    const orderedKeys = [
      ...arrange(keptKeys.filter(opensWithBest)),
      ...arrange(afterBest),
    ];
    rankTrace?.place('after_best', afterBest);

    const alsoAtByKey = new Map<string, number>();
    const keyOfDoc = new Map<string, string>();
    const copiesByKey = new Map<string, string[]>();
    const followersByKey = new Map<string, string[]>();
    const capReach =
      coords !== undefined && (distance === undefined || distance <= 0);
    const shownByKey = new Map<string, string>();
    const ids = orderedKeys.map((key) => {
      const found = copies?.get(key);
      const all = found?.docs ?? seenByKey.get(key) ?? [];
      const shown = pickShown({
        key,
        copiesNearestFirst:
          outlines && found?.nearestToOutline !== undefined
            ? [found.nearestToOutline]
            : coords && found?.nearestWithPoint !== undefined
              ? [found.nearestWithPoint]
              : undefined,
        docRank,
        seenCopies: seenByKey.get(key) ?? [],
      });
      let eligible = [...new Set(all)].filter((id) => id !== shown);
      if (found === undefined) {
        eligible = [...new Set(seenByKey.get(key) ?? [])].filter(
          (id) => id !== shown,
        );
      } else if (!coords) {
        const rank = (id: string) => docRank.get(id) ?? Number.MAX_SAFE_INTEGER;
        eligible = eligible
          .map((id, i) => ({ id, i }))
          .sort((x, y) => rank(x.id) - rank(y.id) || x.i - y.i)
          .map((entry) => entry.id);
      }
      if (found !== undefined && capReach) {
        eligible = eligible.filter((id) => {
          const meters = found.meters.get(id);
          return meters === undefined || meters <= FOLLOWER_MAX_METERS;
        });
      }
      const ordered = [shown, ...eligible];
      copiesByKey.set(key, ordered);
      followersByKey.set(key, eligible);
      alsoAtByKey.set(key, eligible.length);
      for (const id of ordered) keyOfDoc.set(id, key);
      shownByKey.set(key, shown);
      return shown;
    });
    const scores = new Map(
      ids.map((id, i) => [id, scoreOfKey.get(orderedKeys[i]) ?? 0]),
    );
    for (const [id, key] of keys) {
      if (inKept.has(key) && !keyOfDoc.has(id)) keyOfDoc.set(id, key);
    }
    const meters =
      args.wantsMeters && coords && copies
        ? new Map(
            ids.flatMap((id, i): [string, number][] => {
              const nearest = copies.get(orderedKeys[i])?.nearestMeters;
              return nearest === undefined ? [] : [[id, nearest]];
            }),
          )
        : undefined;
    rankTrace?.services(keyOfDoc);
    return {
      ids,
      scores,
      ...(meters && { meters }),
      dedupe: {
        alsoAtByKey,
        keyOfDoc,
        copiesByKey,
        followersByKey,
        degraded: copies === undefined,
      },
      listCut,
    };
  }

  private listCutoff({ list, keys, examined }: ListCut): RelevanceCutoffDto {
    const applied = keys.size < examined;
    return {
      applied,
      reason: applied ? null : 'no_elbow',
      kept: keys.size,
      matched_before_cutoff: examined,
      cutoff_score: applied ? CUT_TABLE[list].line : null,
      candidates_examined: examined,
    };
  }

  /** The ids in the order of `sort`. A failed read keeps the order they came in. */
  private async sortIds(args: {
    index: string;
    preference: string;
    ids: string[];
    sort: Sort;
  }): Promise<string[]> {
    const { index, preference, ids, sort } = args;
    if (ids.length === 0) return ids;
    try {
      const response = await this.metrics.observeDownstream(
        'elasticsearch',
        'hybrid_list_sort',
        () =>
          this.elasticsearchService.search({
            index,
            preference,
            size: ids.length,
            _source: false,
            track_total_hits: false,
            query: { bool: { filter: [{ ids: { values: ids } }] } },
            sort,
          }),
      );
      if (isPartialElasticsearchResult(response)) {
        throw new Error('partial response');
      }
      const sorted = response.hits.hits.map((hit) => hit._id as string);
      return [...new Set([...sorted, ...ids])];
    } catch (error) {
      noteDegraded();
      this.logger.warn(`List sort failed: ${(error as Error).message}`);
      return ids;
    }
  }

  /** The filters, or one of `ids`: the crisis pins stay when a filter fails them. */
  private orIds(
    filters: QueryDslQueryContainer[],
    ids: string[],
  ): QueryDslQueryContainer[] {
    if (ids.length === 0) return filters;
    return [
      {
        bool: {
          should: [{ bool: { filter: filters } }, { ids: { values: ids } }],
          minimum_should_match: 1,
        },
      },
    ];
  }

  /** `group_by=location`: every location of the kept services that passes the filters. */
  private async locationsOf(args: {
    index: string;
    preference: string;
    ids: string[];
    info: DedupeInfo;
    crisisIds: string[];
    filters: QueryDslQueryContainer[];
    sort?: Sort;
  }): Promise<string[]> {
    const { index, preference, ids, info, crisisIds, filters, sort } = args;
    const pinned = new Set(crisisIds);
    const all = [
      ...new Set(
        ids.flatMap((id) => {
          const key = info.keyOfDoc.get(id);
          return [id, ...((key && info.copiesByKey.get(key)) || [])];
        }),
      ),
    ].filter((id) => !pinned.has(id));
    let kept: string[];
    try {
      const matching = await this.matchingIds({
        index,
        preference,
        ids: all,
        filters,
      });
      kept = all.filter((id) => matching.has(id));
    } catch (error) {
      noteDegraded();
      this.logger.warn(
        `Location narrowing failed: ${(error as Error).message}`,
      );
      kept = ids.filter((id) => !pinned.has(id));
    }
    return [
      ...crisisIds,
      ...(sort
        ? await this.sortIds({ index, preference, ids: kept, sort })
        : kept),
    ];
  }

  /** One page of a list, or its pins, read by id. `inOrderOf` puts the hits in order. */
  private buildListRequest(args: {
    index: string;
    preference: string;
    ids: string[];
    within?: { filters: QueryDslQueryContainer[]; alsoIds: string[] };
    selectedNeeds?: string[];
    sort?: Sort;
  }): SearchRequest {
    const { index, preference, ids, within, selectedNeeds = [], sort } = args;
    const byId = { ids: { values: ids } };
    return {
      index,
      preference,
      from: 0,
      size: ids.length,
      track_total_hits: true,
      _source: this.hybridSourceExcludes(),
      ...(selectedNeeds.length > 0 && {
        script_fields: { matched_needs: buildMatchedNeedsField(selectedNeeds) },
      }),
      query: within
        ? {
            bool: {
              should: [
                { bool: { filter: [...within.filters, byId] } },
                { ids: { values: within.alsoIds } },
              ],
              minimum_should_match: 1,
            },
          }
        : { bool: { filter: [byId] } },
      ...(sort && { sort }),
    };
  }

  /** How many cards each filter value leaves after a click. A document with no key is its own card. */
  private serviceFacetsOf(args: {
    index: string;
    preference: string;
    tenantFacets: FacetConfig[];
    lang: string;
    groups: Record<string, QueryDslQueryContainer[]>;
    ids: string[];
    keyOf: ReadonlyMap<string, string>;
  }) {
    const { index, preference, tenantFacets, lang, groups, ids } = args;
    if (tenantFacets.length === 0 || ids.length === 0) return undefined;
    const values: FacetValueReads = {};
    const labels: FacetValueReads[string] = {};
    for (const facet of tenantFacets) {
      const reads = Object.entries(
        SearchUtilsService.buildFacetAggregations([facet], lang),
      ) as [string, FacetValueReads[string][string]][];
      const isLabel = ([name]: [string, unknown]) =>
        name.startsWith(`label_${facet.facet}_`);
      Object.assign(labels, Object.fromEntries(reads.filter(isLabel)));
      values[facet.facet] = Object.fromEntries(
        reads.filter((read) => !isLabel(read)),
      );
    }
    const keyOf = new Map(args.keyOf);
    return {
      request: {
        index,
        preference,
        ...serviceFacetsRead({ values, labels, groups, ids }),
      } as SearchRequest,
      count: (response: {
        hits: { hits: Parameters<typeof countTermsPerService>[0]['hits'] };
        aggregations?: Record<string, AggregationsStringTermsAggregate>;
      }) => ({
        ...response.aggregations,
        ...countTermsPerService({
          values,
          hits: response.hits.hits,
          keyOf: (id) => keyOf.get(id) ?? id,
          filteredFacets: Object.keys(groups).filter(
            (name) => groups[name].length > 0,
          ),
        }),
      }),
    };
  }

  private async foldPage(args: {
    options: HybridSearchOptions;
    request: SearchRequest;
    dedupeInfo: DedupeInfo | undefined;
    leaderHits: SearchHit[];
    toHit: (hit: EsHit<SearchSource>) => SearchHit;
    followerRead?: FollowerRead;
  }): Promise<SearchHit[]> {
    const { options, request, dedupeInfo, leaderHits, toHit, followerRead } =
      args;
    if (!dedupeInfo) return leaderHits;
    const keyOfHit = (hit: SearchHit) =>
      dedupeInfo.keyOfDoc.get(hit._id as string) ??
      serviceKeyOf(hit._id as string, hit._source);

    if (dedupeInfo.degraded) {
      return leaderHits.map((hit) => {
        const key = keyOfHit(hit);
        const count = dedupeInfo.alsoAtByKey.get(key);
        return {
          ...hit,
          group_key: dedupeInfo.publicKey(key),
          ...(count === undefined ? {} : { also_at_count: count }),
        };
      });
    }

    const leaderIds = new Set(leaderHits.map((hit) => hit._id as string));
    const chosen = this.chooseFollowers(
      dedupeInfo,
      leaderHits.map((hit) => ({ id: hit._id as string, key: keyOfHit(hit) })),
      leaderIds,
    );

    const wanted = [...chosen.values()].flat();
    let followerHits = new Map<string, SearchHit>();
    let failed = false;
    if (wanted.length > 0) {
      try {
        followerHits = await this.readFollowers(
          request,
          wanted,
          toHit,
          followerRead,
          options.decided !== undefined,
        );
      } catch (error) {
        failed = true;
        this.logger.warn(
          `RRF followers failed, leaders only: ${(error as Error).message}`,
        );
        noteDegraded();
      }
    }

    const out: SearchHit[] = [];
    const placed = new Set<string>();
    for (const hit of leaderHits) {
      const key = keyOfHit(hit);
      const groupKey = dedupeInfo.publicKey(key);
      if (failed) {
        out.push({ ...hit, group_key: groupKey });
        continue;
      }
      const followers = placed.has(key)
        ? []
        : (chosen.get(key) ?? [])
            .map((id) => followerHits.get(id))
            .filter(
              (follower): follower is SearchHit => follower !== undefined,
            );
      placed.add(key);
      const eligible = dedupeInfo.followersByKey.get(key) ?? [];
      const size = 1 + followers.length;
      const total = 1 + eligible.length;
      out.push({
        ...hit,
        group_key: groupKey,
        group_size: size,
        ...(total > size ? { group_total: total } : {}),
        also_at_count: size - 1,
      });
      for (const follower of followers) {
        out.push({ ...follower, group_key: groupKey, folded: true });
      }
    }
    return out;
  }

  private chooseFollowers(
    dedupeInfo: DedupeInfo,
    leaders: { id: string; key: string }[],
    leaderIds: Set<string>,
  ): Map<string, string[]> {
    const chosen = new Map<string, string[]>();
    for (const { key } of leaders) {
      if (chosen.has(key)) continue;
      const ids = (dedupeInfo.followersByKey.get(key) ?? [])
        .filter((id) => !leaderIds.has(id))
        .slice(0, dedupeInfo.takeByKey?.get(key) ?? 0);
      chosen.set(key, ids);
    }
    return chosen;
  }

  /**
   * Starts the follower read for the planned page while the main search runs,
   * so the read leaves the stage after it. A filter can drop a planned leader;
   * `readFollowers` then reads the ids the prefetch missed.
   */
  private startFollowerRead(
    request: SearchRequest,
    dedupeInfo: DedupeInfo | undefined,
  ): FollowerRead | undefined {
    if (!dedupeInfo || dedupeInfo.degraded || !dedupeInfo.windowLeaders) {
      return undefined;
    }
    const leaders = dedupeInfo.windowLeaders.flatMap((id) => {
      const key = dedupeInfo.keyOfDoc.get(id);
      return key === undefined ? [] : [{ id, key }];
    });
    const planned = [
      ...this.chooseFollowers(
        dedupeInfo,
        leaders,
        new Set(dedupeInfo.windowLeaders),
      ).values(),
    ].flat();
    if (planned.length === 0) return undefined;
    const settled = this.fetchFollowerDocs(request, planned).then(
      (docs) => ({ docs }),
      (error: unknown) => ({ error }),
    );
    return { ids: new Set(planned), settled };
  }

  private async readFollowers(
    request: SearchRequest,
    wanted: string[],
    toHit: (hit: EsHit<SearchSource>) => SearchHit,
    prefetched?: FollowerRead,
    mayBeGone = false,
  ): Promise<Map<string, SearchHit>> {
    const docs = new Map<string, EsHit<SearchSource>>();
    const early = prefetched ? await prefetched.settled : undefined;
    const prefetchOk = early !== undefined && 'docs' in early;
    if (prefetchOk) {
      for (const [id, doc] of early.docs) docs.set(id, doc);
    }
    const retry = wanted.filter(
      (id) => !docs.has(id) && !(prefetchOk && prefetched?.ids.has(id)),
    );
    if (retry.length > 0) {
      for (const [id, doc] of await this.fetchFollowerDocs(request, retry)) {
        docs.set(id, doc);
      }
    }
    const byId = new Map<string, SearchHit>();
    for (const id of wanted) {
      const doc = docs.get(id);
      if (doc) byId.set(id, toHit(doc));
    }
    const missing = wanted.length - byId.size;
    if (missing > 0) {
      this.logger.warn(`RRF followers missing from the read: ${missing}`);
      if (!mayBeGone) noteDegraded();
    }
    return byId;
  }

  private async fetchFollowerDocs(
    request: SearchRequest,
    ids: string[],
  ): Promise<Map<string, EsHit<SearchSource>>> {
    const followerRequest: SearchRequest = {
      ...request,
      from: 0,
      size: ids.length,
      track_total_hits: false,
      query: { bool: { filter: [{ ids: { values: ids } }] } },
    };
    delete followerRequest.aggs;
    delete followerRequest.aggregations;
    delete followerRequest.sort;
    const response = await this.metrics.observeDownstream(
      'elasticsearch',
      'hybrid_rrf_followers',
      () =>
        this.elasticsearchService.search<
          SearchSource,
          Record<string, AggregationsStringTermsAggregate>
        >(followerRequest),
    );
    if (response.timed_out || (response._shards?.failed ?? 0) > 0) {
      throw new Error('partial response');
    }
    const byId = new Map<string, EsHit<SearchSource>>();
    for (const hit of response.hits.hits) {
      if (hit._id !== undefined) byId.set(hit._id, hit);
    }
    return byId;
  }

  private searchCopies(
    args: { index: string; preference: string },
    query: QueryDslQueryContainer,
    coords: number[] | undefined,
    outlines: ReachGeometry[] | undefined,
    idCount: number,
    lean: boolean,
  ) {
    return this.metrics.observeDownstream(
      'elasticsearch',
      'hybrid_rrf_copies',
      () =>
        this.elasticsearchService.search({
          index: args.index,
          preference: args.preference,
          size: Math.max(
            lean ? NAMED_COPIES_LIMIT : SERVICE_COPIES_LIMIT,
            idCount,
          ),
          ...(lean
            ? {
                ...docValuesOnly([SERVICE_NAME_FIELD, 'location.point']),
                seq_no_primary_term: true,
              }
            : {
                _source: outlines
                  ? [...SERVICE_KEY_SOURCE, 'location.point']
                  : SERVICE_KEY_SOURCE,
              }),
          track_total_hits: true,
          query,
          sort: coords
            ? [SearchUtilsService.getGeoDistanceSort(coords)]
            : ['_doc'],
        }),
    );
  }

  private checkCopies(response: EsCopies): EsCopies['hits']['hits'] {
    if (response.timed_out || (response._shards?.failed ?? 0) > 0) {
      throw new Error('partial response');
    }
    const total = response.hits.total;
    const totalCount = typeof total === 'number' ? total : total?.value;
    if (totalCount === undefined || totalCount > response.hits.hits.length) {
      throw new Error('copies cut short');
    }
    return response.hits.hits;
  }

  /** The locations of `ids`, and with `names` every location of a service with such a name. */
  private copiesQuery(
    filters: QueryDslQueryContainer[],
    ids: string[],
    names: string[] | undefined,
    should: QueryDslQueryContainer[] = [],
  ): QueryDslQueryContainer {
    const byId = { ids: { values: ids } };
    const wanted = names
      ? {
          bool: {
            should: [byId, { terms: { [SERVICE_NAME_FIELD]: names } }],
            minimum_should_match: 1,
          },
        }
      : byId;
    return {
      bool: {
        filter: [...filters, wanted],
        ...(should.length > 0 && { should }),
      },
    };
  }

  private async readCopies(
    request: CopiesRequest,
  ): Promise<EsCopies['hits']['hits']> {
    const { filters, ids, names, coords, outlines } = request;
    const hits = this.checkCopies(
      await this.searchCopies(
        request,
        this.copiesQuery(filters, ids, names),
        coords,
        outlines,
        ids.length,
        names !== undefined,
      ),
    );
    return names ? this.withFacts(request, hits) : hits;
  }

  private runCopiesBatch(
    requests: ReadonlyMap<number, CopiesRequest>,
  ): Promise<Map<number, Promise<CopiesReply>>> {
    const { base, folded, alone } = foldable(
      requests,
      (r) => r.filters,
      (r) => [r.index, r.preference, r.coords, r.outlines, !r.names],
    );
    const union = [
      ...new Set([...folded.keys()].flatMap((p) => requests.get(p)!.ids)),
    ];
    const unionNames = base.names && [
      ...new Set([...folded.keys()].flatMap((p) => requests.get(p)!.names!)),
    ];
    if (
      union.length > (unionNames ? NAMED_COPIES_LIMIT : SERVICE_COPIES_LIMIT)
    ) {
      alone.push(...folded.keys());
      folded.clear();
    }
    const out = new Map<number, Promise<CopiesReply>>();
    if (folded.size > 0) {
      const narrowExtra = new Map<number, QueryDslQueryContainer[]>();
      const should: QueryDslQueryContainer[] = [];
      const name = (_name: string, filter: QueryDslQueryContainer[]) => {
        if (filter.length > 0) should.push({ bool: { filter, _name } });
      };
      for (const [party, extra] of folded) {
        name(`copies${party}`, extra);
        const narrow = requests.get(party)!.narrow;
        const more = narrow && extraFilters(base.filters, narrow);
        if (more) {
          narrowExtra.set(party, more);
          name(`narrow${party}`, more);
        }
      }
      const shared = this.searchCopies(
        base,
        this.copiesQuery(base.filters, union, unionNames, should),
        base.coords,
        base.outlines,
        union.length,
        unionNames !== undefined,
      );
      const checked = shared.then((response) => {
        const hits = this.checkCopies(response);
        return unionNames ? this.withFacts(base, hits) : hits;
      });
      const replyTo = (
        hits: EsCopies['hits']['hits'],
        party: number,
        extra: QueryDslQueryContainer[],
      ): CopiesReply => {
        const request = requests.get(party)!;
        const ids = new Set(request.ids);
        const names = new Set(request.names);
        const isWanted = (hit: (typeof hits)[number]) =>
          ids.has(hit._id as string) ||
          names.has(docValueOf(hit, SERVICE_NAME_FIELD) ?? '');
        const matches = (hit: (typeof hits)[number], query: string) =>
          (hit.matched_queries as string[] | undefined)?.includes(query) ===
          true;
        const own = hits.filter(
          (hit) =>
            isWanted(hit) &&
            (extra.length === 0 || matches(hit, `copies${party}`)),
        );
        const more = narrowExtra.get(party);
        return {
          hits: own,
          ...(more && {
            narrowed: new Set(
              hits
                .filter(
                  (hit) =>
                    isWanted(hit) &&
                    (more.length === 0 || matches(hit, `narrow${party}`)),
                )
                .map((hit) => hit._id as string),
            ),
          }),
        };
      };
      for (const [party, extra] of folded) {
        out.set(
          party,
          checked.then((hits) => replyTo(hits, party, extra)),
        );
      }
    }
    for (const party of alone) {
      out.set(
        party,
        this.readCopies(requests.get(party)!).then((hits) => ({ hits })),
      );
    }
    return Promise.resolve(out);
  }

  private async fetchServiceCopies(
    args: {
      index: string;
      preference: string;
      documentFacts: DocumentFactsReads;
      batch?: BatchSeat;
      narrowFilters?: () => QueryDslQueryContainer[] | undefined;
    },
    filters: QueryDslQueryContainer[],
    seenDocIds: string[],
    coords: number[] | undefined,
    outlines?: ReachGeometry[],
    names?: string[],
  ): Promise<Map<string, ServiceCopies>> {
    const request: CopiesRequest = {
      index: args.index,
      preference: args.preference,
      documentFacts: args.documentFacts,
      filters,
      ids: seenDocIds,
      names,
      coords,
      outlines,
      narrow: args.batch && args.narrowFilters?.(),
    };
    const hits =
      (await args.batch?.batch.joinCopies(args.batch.party, request))?.hits ??
      (await this.readCopies(request));
    const found = new Map<string, ServiceCopies>();
    for (const hit of hits) {
      if (hit._id === undefined) continue;
      const key =
        (hit as Partial<HitWithFacts<typeof hit>>).facts?.key ??
        serviceKeyOf(hit._id, hit._source);
      let entry = found.get(key);
      if (!entry) {
        entry = { docs: [], meters: new Map() };
        found.set(key, entry);
      }
      entry.docs.push(hit._id);
      if (outlines) {
        const point = lonLatOf(
          (hit._source as { location?: { point?: unknown } } | undefined)
            ?.location?.point ??
            (hit.fields?.['location.point'] as unknown[] | undefined)?.[0],
        );
        const miles = point ? milesToOutlines(point, outlines) : undefined;
        if (
          miles !== undefined &&
          (entry.nearestOutlineMiles === undefined ||
            miles < entry.nearestOutlineMiles)
        ) {
          entry.nearestToOutline = hit._id;
          entry.nearestOutlineMiles = miles;
        }
      }
      const value = hit.sort?.[0];
      if (
        coords &&
        typeof value === 'number' &&
        Number.isFinite(value) &&
        value < NO_POINT_METERS
      ) {
        entry.meters.set(hit._id, value);
        if (entry.nearestWithPoint === undefined) {
          entry.nearestWithPoint = hit._id;
          entry.nearestMeters = value;
        }
      }
    }
    return found;
  }

  private async eligibilityFieldsOf(
    args: { index: string; preference: string },
    ids: string[],
  ): Promise<Map<string, EligibilityFields | undefined>> {
    const res = await this.metrics.observeDownstream(
      'elasticsearch',
      'hybrid_eligibility_fields',
      () =>
        this.elasticsearchService.search<EligibilityFields>({
          index: args.index,
          preference: args.preference,
          size: ids.length,
          track_total_hits: false,
          _source: [...ELIGIBILITY_SOURCE_FIELDS],
          query: { ids: { values: ids } },
        }),
    );
    return new Map(res.hits.hits.map((h) => [h._id as string, h._source]));
  }

  /**
   * The eligibility vote weights (ADR 0042) of the services in the taxonomy
   * and need lists. Only when the call carries `eligibility`. Unknown stays
   * safe: no ids, no labelled documents in the index, or a failed read, gives
   * no weights (a failed read also marks the response degraded). When the
   * ml-broker eligibility answer failed (`unavailable`), no weight applies;
   * the response is degraded only if a read service has an eligibility card.
   */
  private async eligibilityWeightsFor(
    args: {
      index: string;
      preference: string;
      eligibility?: { values: string[]; unavailable?: boolean };
    },
    candidates: string[],
    known?: ReadonlyMap<string, EligibilityFields>,
  ): Promise<ReadonlyMap<string, number>> {
    const ids = [...new Set(candidates)];
    if (!args.eligibility || ids.length === 0) return new Map();
    return withSpan('hybrid.eligibility_fields', async (span) => {
      span.setAttribute('hybrid.eligibility.ids', ids.length);
      if (!(await this.indexHasLabelledDocs(args.index))) {
        span.setAttribute('hybrid.eligibility.skipped', true);
        return new Map<string, number>();
      }
      try {
        const fields = known ?? (await this.eligibilityFieldsOf(args, ids));
        if (args.eligibility.unavailable) {
          if ([...fields.values()].some((f) => f?.elig_restrictions?.length)) {
            noteDegraded();
          }
          return new Map<string, number>();
        }
        const weights = eligibilityWeights(
          fields,
          args.eligibility.values,
          ELIGIBILITY_DEMOTE,
        );
        this.logger.debug(`eligibility demoted: ${weights.size}`);
        return weights;
      } catch (error) {
        noteDegraded();
        this.logger.warn(
          `Eligibility fields read failed, lists unchanged: ${(error as Error).message}`,
        );
        return new Map<string, number>();
      }
    });
  }

  private readonly labelledDocsByIndex = new Map<
    string,
    { at: number; has: boolean }
  >();

  /** One count per index and minute; a failed count reads as "has labelled". */
  private async indexHasLabelledDocs(index: string): Promise<boolean> {
    const cached = this.labelledDocsByIndex.get(index);
    if (cached && Date.now() - cached.at < LABELLED_DOCS_TTL_MS) {
      return cached.has;
    }
    try {
      const response = await readBesideList('label_check', () =>
        this.metrics.observeDownstream(
          'elasticsearch',
          'hybrid_eligibility_labelled_count',
          () =>
            this.elasticsearchService.count({
              index,
              query: { term: { elig_status: 'labelled' } },
            }),
        ),
      );
      if (isPartialElasticsearchResult(response)) {
        throw new Error('partial response');
      }
      const has = response.count > 0;
      this.labelledDocsByIndex.set(index, { at: Date.now(), has });
      return has;
    } catch {
      return true;
    }
  }

  private withEligibilityWeights(
    list: RankedList | undefined,
    weights: ReadonlyMap<string, number>,
  ): RankedList | undefined {
    if (!list || weights.size === 0) return list;
    const itemWeights = new Map(list.itemWeights);
    for (const id of list.ids) {
      const demote = weights.get(id);
      if (demote !== undefined) {
        itemWeights.set(id, (itemWeights.get(id) ?? 1) * demote);
      }
    }
    return { ...list, itemWeights };
  }

  /**
   * Distance in meters from `coords` for each of `ids` that has a map point.
   * Never rejects: on error the map is empty and no pin is treated as far.
   */
  private async fetchPinMeters(
    args: { index: string; preference: string },
    filters: QueryDslQueryContainer[],
    ids: string[],
    coords: number[],
  ): Promise<Map<string, number>> {
    try {
      const response = await this.metrics.observeDownstream(
        'elasticsearch',
        'hybrid_pin_distance',
        () =>
          this.elasticsearchService.search({
            index: args.index,
            preference: args.preference,
            size: ids.length,
            _source: false,
            track_total_hits: false,
            query: { bool: { filter: [...filters, { ids: { values: ids } }] } },
            sort: [SearchUtilsService.getGeoDistanceSort(coords)],
          }),
      );
      const meters = new Map<string, number>();
      for (const hit of response.hits.hits) {
        const value = hit.sort?.[0];
        if (
          hit._id !== undefined &&
          typeof value === 'number' &&
          Number.isFinite(value) &&
          value < NO_POINT_METERS
        ) {
          meters.set(hit._id, value);
        }
      }
      return meters;
    } catch (error) {
      this.logger.warn(`pin distance failed: ${(error as Error).message}`);
      return new Map();
    }
  }

  private async fetchOutlineMiles(
    args: { index: string; preference: string },
    filters: QueryDslQueryContainer[],
    ids: string[],
    outlines: ReachGeometry[],
  ): Promise<Map<string, number>> {
    const response = await this.metrics.observeDownstream(
      'elasticsearch',
      'hybrid_outline_point',
      () =>
        this.elasticsearchService.search({
          index: args.index,
          preference: args.preference,
          size: ids.length,
          _source: ['location.point'],
          track_total_hits: false,
          query: { bool: { filter: [...filters, { ids: { values: ids } }] } },
        }),
    );
    const miles = new Map<string, number>();
    for (const hit of response.hits.hits) {
      const point = lonLatOf(
        (hit._source as { location?: { point?: unknown } } | undefined)
          ?.location?.point,
      );
      if (hit._id !== undefined && point) {
        miles.set(hit._id, milesToOutlines(point, outlines));
      }
    }
    return miles;
  }

  private async fetchPinOutlineMeters(
    args: { index: string; preference: string },
    filters: QueryDslQueryContainer[],
    ids: string[],
    outlines: ReachGeometry[],
  ): Promise<Map<string, number>> {
    try {
      const miles = await this.fetchOutlineMiles(args, filters, ids, outlines);
      return new Map(
        [...miles].map(([id, value]) => [id, value * METERS_PER_MILE]),
      );
    } catch (error) {
      this.logger.warn(`pin outline read failed: ${(error as Error).message}`);
      return new Map();
    }
  }

  /**
   * The proximity list: the ids of `pool` (the kept set) ordered by distance
   * to `coords`, nearest first. The pool is relevance-gated on purpose: a
   * close but irrelevant service must not win. A service with no
   * `location.point` gets no vote. Distance ties break by position in `pool`
   * (relevance order), sorted here because Elasticsearch tie order is not
   * stable. Rejects when the request fails; `fetchFusedOrder` handles that.
   */
  private async milesByKey(input: {
    args: { index: string; preference: string; strictDistance: boolean };
    filters: QueryDslQueryContainer[];
    coords: number[];
    keptKeys: string[];
    seenByKey: ReadonlyMap<string, string[]>;
    keys: ReadonlyMap<string, string>;
    copies: ReadonlyMap<string, ServiceCopies> | undefined;
  }): Promise<Map<string, number>> {
    const { args, filters, coords, keptKeys, seenByKey, keys, copies } = input;
    const miles = new Map<string, number>();
    if (copies) {
      for (const key of keptKeys) {
        const meters = copies.get(key)?.nearestMeters;
        if (meters !== undefined) miles.set(key, meters / METERS_PER_MILE);
      }
      return miles;
    }
    const pool = keptKeys.flatMap((key) => seenByKey.get(key) ?? []);
    for (const p of await this.runProximityList(
      args,
      filters,
      pool,
      coords,
      args.strictDistance,
    )) {
      const key = keys.get(p.id) ?? p.id;
      const value = p.meters / METERS_PER_MILE;
      if (value < (miles.get(key) ?? Number.POSITIVE_INFINITY)) {
        miles.set(key, value);
      }
    }
    return miles;
  }

  private async runProximityList(
    args: { index: string; preference: string },
    filters: QueryDslQueryContainer[],
    pool: string[],
    coords: number[],
    strict: boolean,
  ): Promise<{ id: string; meters: number }[]> {
    const response = await this.metrics.observeDownstream(
      'elasticsearch',
      'hybrid_rrf_proximity',
      () =>
        this.elasticsearchService.search({
          index: args.index,
          preference: args.preference,
          size: pool.length,
          _source: false,
          track_total_hits: false,
          query: {
            bool: {
              filter: [...filters, { ids: { values: pool } }],
            },
          },
          sort: [SearchUtilsService.getGeoDistanceSort(coords)],
        }),
    );
    const position = new Map(pool.map((id, i) => [id, i]));
    return response.hits.hits
      .filter((h): h is typeof h & { _id: string } => h._id !== undefined)
      .flatMap((h) => {
        const value = h.sort?.[0];
        // Elasticsearch sorts a doc with no point last, with the value "Infinity".
        if (hasNoPoint(value)) return [];
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          if (strict) throw new Error('proximity sort value unreadable');
          return [];
        }
        return [{ id: h._id, meters: value }];
      })
      .sort(
        (x, y) =>
          x.meters - y.meters ||
          (position.get(x.id) ?? 0) - (position.get(y.id) ?? 0),
      );
  }

  /**
   * Per-word idf over the tenant's documents, so the name edge tier weights a
   * word by how rare it is instead of by how rare its prefix is among names.
   * Cached per word: one multi-get for all words, one Elasticsearch probe for
   * the words that missed, one multi-set for what the probe found.
   * Never rejects: any failure returns null and the flat name match stays.
   */
  private async getWordRarity(
    index: string,
    tenantId: string,
    lang: string,
    queryStr: string,
    preference: string,
  ): Promise<WordRarity> {
    if (queryStr.trim().length === 0) return null;
    const words = contentWords(queryStr, lang);
    if (words.length === 0) {
      return {
        words: {},
        splits: [],
        typoClauses: true,
        unknown: [],
        docs: {},
      };
    }

    try {
      const keys = words.map((w) => wordRarityCacheKey(tenantId, lang, w));
      const cached =
        await this.requestCacheService.getMany<WordRarityEntry>(keys);
      const entries = new Map<string, WordRarityEntry>();
      const missing: string[] = [];
      words.forEach((w, i) => {
        const hit = cached[i];
        if (
          hit &&
          typeof hit.idf === 'number' &&
          typeof hit.docs === 'number' &&
          (hit.correction !== undefined || !isSpellCandidate(w, lang))
        ) {
          entries.set(w, hit);
        } else missing.push(w);
      });

      if (missing.length > 0) {
        // A failed probe throws, so nothing is written to the cache.
        const probed = await this.probeWordRarity(
          index,
          tenantId,
          missing,
          preference,
          lang,
        );
        const toCache: Record<string, WordRarityEntry> = {};
        for (const [w, probe] of probed) {
          entries.set(w, probe.entry);
          if (probe.complete) {
            toCache[wordRarityCacheKey(tenantId, lang, w)] = probe.entry;
          }
        }
        await this.requestCacheService.setMany(toCache, WORD_RARITY_TTL_MS);
        await this.requestCacheService.deleteMany(
          this.wordRarityKeys.add(Object.keys(toCache)),
        );
      }

      const rarity: NonNullable<WordRarity> = {
        words: {},
        splits: [],
        typoClauses: true,
        unknown: [],
        docs: {},
        corrections: {},
      };
      const docs: number[] = [];
      for (const w of words) {
        const entry = entries.get(w)!;
        docs.push(entry.docs);
        rarity.docs[w] = entry.docs;
        if (entry.docs === 0) rarity.unknown.push(w);
        rarity.words[w] = entry.idf;
        if (entry.correction) rarity.corrections![w] = entry.correction;
        if (entry.split) rarity.splits.push({ word: w, ...entry.split });
      }
      rarity.typoClauses = needsTypoClauses(docs, words.length);
      return rarity;
    } catch (error) {
      noteDegraded();
      this.logger.warn(
        `Word rarity lookup failed, keeping flat name match: ${(error as Error).message}`,
      );
      return null;
    }
  }

  /** Starts the query embedding. Never rejects: a failure logs the same warning as before and resolves undefined (lexical-only fallback). */
  startEmbedding(
    query: string,
    rankingVersion?: RankingVersion,
  ): Promise<number[] | undefined> {
    return this.embedQuery(query, rankingVersion).catch((err: Error) => {
      noteDegraded();
      this.logger.warn(
        `Embedding failed, falling back to lexical-only: ${err.message}`,
      );
      return undefined;
    });
  }

  /**
   * One size-0 Elasticsearch request that counts documents for every word and
   * for every split candidate of those words. `complete` is false for a word
   * whose split candidates were cut by MAX_SPLIT_BUCKETS: that entry is right
   * for this request only, so it is not cached.
   */
  private async probeWordRarity(
    index: string,
    tenantId: string,
    words: string[],
    preference: string,
    lang: string,
  ): Promise<Map<string, { entry: WordRarityEntry; complete: boolean }>> {
    const buckets: Record<string, QueryDslQueryContainer> = {};
    words.forEach((w, i) => {
      buckets[`w${i}`] = {
        multi_match: {
          query: w,
          type: 'phrase_prefix',
          fields: WORD_RARITY_FIELDS,
        },
      };
    });
    // Document count per word over the general recall fields: the same fields
    // the recall clause searches, so a word with few documents here is a word
    // the recall clause barely matches (the typo gate, ISS-2793).
    words.forEach((w, i) => {
      buckets[`c${i}`] = {
        multi_match: {
          query: w,
          fields: SearchUtilsService.V2_GENERAL_RECALL_FIELDS,
        },
      };
    });
    // Split candidates ("foo dbank", "food bank", ...) are counted as exact
    // phrases, so the index's own counts pick the real split.
    let splitBuckets = 0;
    const candidates: string[][] = [];
    const complete: boolean[] = [];
    words.forEach((w, i) => {
      const all = splitCandidates(w);
      const phrases = all.slice(
        0,
        Math.max(0, MAX_SPLIT_BUCKETS - splitBuckets),
      );
      phrases.forEach((phrase, k) => {
        buckets[`s${i}_${k}`] = {
          multi_match: {
            query: phrase,
            type: 'phrase',
            fields: WORD_RARITY_FIELDS,
          },
        };
      });
      splitBuckets += phrases.length;
      candidates.push(phrases);
      complete.push(phrases.length === all.length);
    });

    const response = await this.metrics.observeDownstream(
      'elasticsearch',
      'hybrid_word_rarity',
      () =>
        this.elasticsearchService.search({
          index,
          preference,
          size: 0,
          track_total_hits: true,
          query: { term: { tenant_id: tenantId } },
          aggs: {
            df: { filters: { filters: buckets } },
          },
        }),
    );

    const total = response.hits?.total;
    const n = typeof total === 'number' ? total : total?.value;
    const counts = (response.aggregations as any)?.df?.buckets;
    if (typeof n !== 'number' || !(n > 0) || !counts) {
      throw new Error('malformed word rarity response');
    }

    const partial = isPartialElasticsearchResult(response);
    const corrections = await this.probeSpelling(
      index,
      new Map(
        words
          .map((w, i) => [w, counts[`c${i}`]?.doc_count as number] as const)
          .filter(
            ([w, docs]) =>
              isSpellCandidate(w, lang) && docs <= TYPO_GATE_MAX_DOCS,
          ),
      ),
      preference,
      lang,
    );
    const out = new Map<
      string,
      { entry: WordRarityEntry; complete: boolean }
    >();
    words.forEach((w, i) => {
      const df = counts[`w${i}`]?.doc_count;
      if (typeof df !== 'number') {
        throw new Error('malformed word rarity response');
      }

      const docs = counts[`c${i}`]?.doc_count;
      if (typeof docs !== 'number') {
        throw new Error('malformed word rarity response');
      }

      // Keep the most common split, and only when it is more common than the
      // run-together word itself.
      let best: { phrase: string; df: number } | null = null;
      candidates[i].forEach((phrase, k) => {
        const phraseDf = counts[`s${i}_${k}`]?.doc_count;
        if (typeof phraseDf === 'number' && (!best || phraseDf > best.df)) {
          best = { phrase, df: phraseDf };
        }
      });
      const top = best as { phrase: string; df: number } | null;
      const correction = corrections.has(w) ? corrections.get(w) : null;
      out.set(w, {
        entry: {
          idf: idf(n, df),
          docs,
          split:
            top && top.df > df && top.df > 0
              ? { phrase: top.phrase, idf: idf(n, top.df) }
              : null,
          ...(correction !== undefined && { correction }),
        },
        complete: complete[i] && !partial && correction !== undefined,
      });
    });
    return out;
  }

  /**
   * Asked only for words the tenant barely has: what the index calls them, and
   * how often the English and Spanish indexes use the typed word. A word
   * maps to `undefined` when the index gave no answer: it is not checked.
   */
  private async probeSpelling(
    index: string,
    tenantDocs: Map<string, number>,
    preference: string,
    lang: string,
  ): Promise<Map<string, string | null | undefined>> {
    const words = [...tenantDocs.keys()];
    const out = new Map<string, string | null | undefined>(
      words.map((w) => [w, undefined]),
    );
    if (words.length === 0) return out;
    const counts: Record<string, QueryDslQueryContainer> = {};
    const suggest: Record<string, any> = {};
    words.forEach((w, i) => {
      counts[`g${i}`] = {
        multi_match: { query: w, fields: SearchUtilsService.FIELDS_TO_QUERY },
      };
      SPELL_FIELDS.forEach((field, j) => {
        suggest[`x${i}_${j}`] = {
          text: w,
          term: {
            field,
            suggest_mode: 'always',
            prefix_length: FUZZY_PREFIX_LENGTH,
            min_word_length: SPELL_MIN_WORD,
            max_edits: 1,
            size: 8,
          },
        };
      });
    });

    try {
      const ask = (request: SearchRequest): Promise<any> =>
        this.metrics.observeDownstream('elasticsearch', 'hybrid_spelling', () =>
          this.elasticsearchService.search(request),
        );
      const [usage, response] = await Promise.all([
        ask({
          index: SPELL_COUNT_INDEX,
          preference,
          size: 0,
          aggs: { i: { filters: { filters: counts } } },
        }),
        ask({ index, preference, size: 0, suggest }),
      ]);
      if ([usage, response].some(isPartialElasticsearchResult)) {
        noteDegraded();
        return out;
      }
      const found = new Map<string, string>();
      words.forEach((w, i) => {
        const indexDocs = usage.aggregations?.i?.buckets?.[`g${i}`];
        const answers = SPELL_FIELDS.map(
          (_f, j) => response.suggest?.[`x${i}_${j}`]?.[0]?.options,
        );
        if (!indexDocs || answers.some((options) => !options)) return;
        const best = pickCorrection({
          word: w,
          tenantDocs: tenantDocs.get(w)!,
          indexDocs: indexDocs.doc_count,
          options: answers.flat(),
          lang,
        });
        if (best) found.set(w, best);
        else out.set(w, null);
      });
      await this.keepTenantSpellings(found, out, ask, { index, preference });
    } catch (error) {
      this.logger.warn(`Spelling lookup failed: ${(error as Error).message}`);
    }
    if ([...out.values()].includes(undefined)) noteDegraded();
    return out;
  }

  /**
   * A suggestion comes from the words of every tenant. It stands only when this
   * tenant has it, and when no organization of this tenant is named with the
   * typed word.
   */
  private async keepTenantSpellings(
    found: Map<string, string>,
    out: Map<string, string | null | undefined>,
    ask: (request: SearchRequest) => Promise<any>,
    target: { index: string; preference: string },
  ): Promise<void> {
    if (found.size === 0) return;
    const pairs = [...found];
    const filters: Record<string, QueryDslQueryContainer> = {};
    pairs.forEach(([word, correction], i) => {
      filters[`o${i}`] = {
        multi_match: { query: word, fields: SPELL_OWN_NAME_FIELDS },
      };
      filters[`h${i}`] = {
        multi_match: {
          query: correction,
          fields: SearchUtilsService.FIELDS_TO_QUERY,
        },
      };
    });
    const response = await ask({
      ...target,
      size: 0,
      aggs: { t: { filters: { filters } } },
    });
    if (isPartialElasticsearchResult(response)) {
      noteDegraded();
      return;
    }
    pairs.forEach(([word, correction], i) => {
      const ownName = response.aggregations?.t?.buckets?.[`o${i}`];
      const has = response.aggregations?.t?.buckets?.[`h${i}`];
      if (!ownName || !has) return;
      out.set(
        word,
        ownName.doc_count === 0 && has.doc_count > 0 ? correction : null,
      );
    });
  }

  /**
   * The words of `text` that the index spells another way, with their spelling.
   * Reads the word counts of the early stage when one runs. Never rejects.
   */
  async spellingOf(
    headers: HeadersDto,
    text: string,
    early?: EarlyRetrieval,
  ): Promise<Record<string, string>> {
    try {
      if (early) {
        const stage1 = (await early.stage) as Awaited<
          ReturnType<typeof this.runClassifyIndependentStage>
        >;
        return stage1.wordRarity?.corrections ?? {};
      }
      const tenantId = headers['x-tenant-id'];
      const lang = headers['accept-language'] || 'en';
      const rarity = await this.getWordRarity(
        await this.resolveHybridIndex(tenantId, lang),
        tenantId,
        lang,
        text,
        shardPreference('hybrid', text),
      );
      return rarity?.corrections ?? {};
    } catch {
      noteDegraded();
      return {};
    }
  }

  /**
   * Embeds the query text. The vector is cached by model and hashed text
   * (24 h by default), so a repeated query skips the embedding API. A cache
   * failure never fails the search: RequestCacheService treats a Redis error
   * as a miss, and a thrown factory writes nothing.
   *
   * v1 (also the default) asks EMBEDDING_BASE_URL only (Lucas 2026-11-25). For
   * v2 with EMBEDDING_LOCAL_BASE_URL set, a miss asks the own TEI server and
   * EMBEDDING_BASE_URL at once and takes the first good answer. Such an answer
   * has its own cache key, so v1 never reads a vector that TEI made.
   */
  async embedQuery(
    query: string,
    rankingVersion: RankingVersion = 'v1',
  ): Promise<number[]> {
    return withSpan('hybrid.embed', async (span) => {
      const text = normalizeQueryText(query);
      const localBaseUrl =
        rankingVersion === 'v2' ? this.embeddingLocalBaseUrl : undefined;
      if (!this.embeddingCacheEnabled || !this.embeddingModel) {
        span.setAttribute('hybrid.embed_cache_hit', false);
        return this.fetchEmbedding(text, span, localBaseUrl);
      }
      const key = queryEmbeddingCacheKey(
        localBaseUrl ? 'race' : 'remote',
        this.embeddingModel,
        text,
      );
      let called = false;
      const packed = await this.requestCacheService.getOrSet<string>(
        key,
        async () => {
          called = true;
          return packEmbedding(
            await this.fetchEmbedding(text, span, localBaseUrl),
          );
        },
        this.embeddingCacheTtlMs,
      );
      const cached = unpackEmbedding(packed);
      if (cached) {
        span.setAttribute('hybrid.embed_cache_hit', !called);
        return cached;
      }
      // A stored value that does not decode counts as a miss: ask the API
      // and overwrite it.
      span.setAttribute('hybrid.embed_cache_hit', false);
      const fresh = await this.fetchEmbedding(text, span, localBaseUrl);
      await this.requestCacheService.setMany(
        { [key]: packEmbedding(fresh) },
        this.embeddingCacheTtlMs,
      );
      return fresh;
    });
  }

  private async requestEmbedding(
    baseUrl: string,
    // null = send no Authorization header (own TEI server has no key).
    apiKey: string | undefined | null,
    operation: 'embed' | 'embed_local',
    model: string,
    query: string,
  ): Promise<number[]> {
    const response = await this.metrics.observeDownstream(
      'embedding',
      operation,
      () =>
        fetch(`${baseUrl}/embeddings`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(apiKey === null ? {} : { Authorization: `Bearer ${apiKey}` }),
          },
          body: JSON.stringify({ model, input: query }),
          signal: AbortSignal.timeout(EMBEDDING_TIMEOUT_MS),
        }),
      (res) => (res.ok ? 'ok' : 'error'),
    );

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Embedding API returned ${response.status}: ${text}`);
    }

    const data: EmbeddingResponse = await response.json();
    return data.data[0].embedding;
  }

  /**
   * One embedding call to EMBEDDING_BASE_URL. With a `localBaseUrl`, it races
   * the own TEI server against it (same model) and records the winner on the
   * span.
   */
  private async fetchEmbedding(
    query: string,
    span: Span,
    localBaseUrl: string | undefined,
  ): Promise<number[]> {
    this.logger.debug(
      `Embedding query: ${describeQueryForLog(query)} using model: ${this.embeddingModel}`,
    );

    if (!this.embeddingBaseUrl || !this.embeddingModel) {
      throw new InternalServerErrorException(
        'EMBEDDING_BASE_URL and EMBEDDING_MODEL must be configured for hybrid search',
      );
    }

    try {
      let embedding: number[];
      if (localBaseUrl) {
        const side =
          (name: EmbeddingSide, call: () => Promise<number[]>) => async () => {
            try {
              return await call();
            } catch (err) {
              this.logger.warn(
                `Embedding ${name} side failed: ${(err as Error).message}`,
              );
              throw err;
            }
          };
        const result = await raceEmbeddings({
          local: side('local', () =>
            this.requestEmbedding(
              localBaseUrl,
              null,
              'embed_local',
              EMBEDDING_LOCAL_MODEL,
              query,
            ),
          ),
          remote: side('remote', () =>
            this.requestEmbedding(
              this.embeddingBaseUrl,
              this.runpodApiKey,
              'embed',
              this.embeddingModel,
              query,
            ),
          ),
        });
        span.setAttribute('hybrid.embed_winner', result.winner);
        embedding = result.embedding;
      } else {
        embedding = await this.requestEmbedding(
          this.embeddingBaseUrl,
          this.runpodApiKey,
          'embed',
          this.embeddingModel,
          query,
        );
      }

      this.logger.debug(`Embedding length: ${embedding.length}`);
      return embedding;
    } catch (error) {
      if (localBaseUrl) span.setAttribute('hybrid.embed_winner', 'none');
      this.logger.error(`Failed to embed query: ${error.message}`, error.stack);
      throw new InternalServerErrorException(
        `Query embedding failed: ${error.message}`,
      );
    }
  }

  private async getTaxonomyCodes(
    queryVector: number[],
    tenantId: string,
    preference: string,
    exact: boolean,
  ): Promise<PredictedTaxonomy[] | undefined> {
    try {
      const result = await this.metrics.observeDownstream(
        'elasticsearch',
        // Label stays 'taxonomy_knn' for dashboard continuity.
        'taxonomy_knn',
        () =>
          this.elasticsearchService.search<{
            code: string;
            name: string;
          }>({
            index: 'hybrid_taxonomies',
            preference,
            size: TAXONOMY_K,
            track_total_hits: false,
            _source: ['code', 'name'],
            ...(exact
              ? {
                  // Exact cosine over the tenant's codes. (1 + cos) / 2 is the
                  // same scale as the knn _score for cosine similarity, so
                  // BASE_TAXONOMY_BOOST x score keeps its meaning. Approximate
                  // knn matched the exact top 10 on 73% of 300 real queries
                  // (ISS-2692).
                  query: {
                    script_score: {
                      query: { term: { tenant_id: tenantId } },
                      script: {
                        source:
                          "(cosineSimilarity(params.qv, 'embedding') + 1.0) / 2.0",
                        params: { qv: queryVector },
                      },
                    },
                  },
                }
              : {
                  knn: {
                    field: 'embedding',
                    query_vector: queryVector,
                    k: TAXONOMY_K,
                    num_candidates: TAXONOMY_NUM_CANDIDATES,
                    filter: [{ term: { tenant_id: tenantId } }],
                  },
                }),
          }),
      );

      return result.hits.hits
        .filter((h) => Boolean(h._source?.code))
        .map((h) => ({
          code: h._source!.code,
          name: h._source!.name ?? '',
          score: h._score ?? 0,
        }));
    } catch (error) {
      this.logger.warn(
        `Taxonomy code lookup failed, continuing without boost: ${error.message}`,
      );
      return undefined;
    }
  }

  /**
   * Nested filter constraining results to a set of taxonomy codes. Shared by
   * the hybrid search hard scope and getDocumentsCount.
   *
   * Default (v1 hybrid): exact `terms` on the keyword field.
   * `includeChildren` (v2 only, ISS-2612): each code matches itself and its
   * child codes on the code boundary. HSIS children start with "." (BD-1800.2000)
   * or "-" (BD-1800.8200-250), so the clauses are the exact term plus
   * `<code>.` and `<code>-` prefixes. BD-1800 never matches BD-18000. Several
   * codes stay an OR (one `bool.should`, minimum_should_match 1).
   */
  private buildHardTaxonomyScopeFilter(
    codes: string[],
    options: { includeChildren?: boolean; anyCase?: boolean } = {},
  ): QueryDslQueryContainer {
    if (!options.includeChildren) {
      return {
        nested: {
          path: 'taxonomies',
          query: { terms: { 'taxonomies.code': codes } },
        },
      };
    }
    const match = (value: string) =>
      options.anyCase ? { value, case_insensitive: true } : value;
    return {
      nested: {
        path: 'taxonomies',
        query: {
          bool: {
            should: codes.flatMap((code) => [
              { term: { 'taxonomies.code': match(code) } },
              { prefix: { 'taxonomies.code': match(`${code}.`) } },
              { prefix: { 'taxonomies.code': match(`${code}-`) } },
            ]),
            minimum_should_match: 1,
          },
        },
      },
    };
  }

  /**
   * One nested constant_score clause per predicted code. constant_score keeps
   * each contribution equal to the boost (no term-IDF noise); the bool sums
   * matching clauses, so a doc carrying several predicted codes accumulates
   * them and the highest-scoring predicted code contributes the most.
   * boost = BASE_TAXONOMY_BOOST * lengthScale * score * (1 + 0.5 / (1 + i))
   *
   * lengthScale grows with the query's token count: the recall clause's BM25
   * sums weak token matches across many fields, so long natural-language
   * queries inflate lexical scores to the hundreds and a flat boost becomes
   * invisible there, while 1–3-token queries keep the balance the boosts were
   * tuned on. 1–3 tokens → ×1; one unit per TAXONOMY_BOOST_TOKENS_PER_UNIT
   * tokens beyond that, capped at TAXONOMY_BOOST_MAX_SCALE.
   */
  private buildTaxonomyBoostClauses(
    predicted: PredictedTaxonomy[],
    queryStr?: string,
  ): QueryDslQueryContainer[] {
    const tokens = queryStr?.trim().split(/\s+/).filter(Boolean).length ?? 1;
    const lengthScale = Math.min(
      TAXONOMY_BOOST_MAX_SCALE,
      Math.max(1, Math.floor(tokens / TAXONOMY_BOOST_TOKENS_PER_UNIT)),
    );
    return predicted.map((sc, i) => ({
      nested: {
        path: 'taxonomies',
        query: {
          constant_score: {
            filter: { term: { 'taxonomies.code': sc.code } },
            boost:
              BASE_TAXONOMY_BOOST *
              lengthScale *
              sc.score *
              (1 + 0.5 / (1 + i)),
          },
        },
        score_mode: 'max',
      },
    }));
  }

  /**
   * Builds the exact / starts-with / phrase tier for one name surface.
   * All clauses target `.lc` (keyword, lowercase normalizer) or `.clean`
   * (tokenized, lowercase+asciifolding only — no stem/stop/synonym), never
   * the analyzed root field, so proper nouns aren't corrupted by stemming.
   *
   * `includeEdge`  – true only for top-level `name` (edge-ngram sub-field).
   *   Each content word adds boost x idf when a name word starts with it;
   *   function words add nothing; a null `wordRarity` keeps the flat OR match.
   * `includePhrase` – enables mid-string phrase matching on `.clean`
   *   (match_phrase + match_phrase_prefix). Suppress for single-token org
   *   queries to avoid noisy mid-field token hits ("health" → every
   *   "X Health Center").
   */
  private buildNameTierClauses(
    field: string,
    boost: number,
    queryStr: string,
    opts: {
      includePhrase: boolean;
      includeEdge?: boolean;
      wordRarity?: WordRarity;
    },
  ): QueryDslQueryContainer[] {
    const queryLower = queryStr.toLowerCase();
    const clauses: QueryDslQueryContainer[] = [
      { term: { [`${field}.lc`]: { value: queryLower, boost } } },
      { prefix: { [`${field}.lc`]: { value: queryLower, boost } } },
    ];
    if (opts.includeEdge) {
      if (opts.wordRarity == null) {
        clauses.push({
          match: { [`${field}.edge`]: { query: queryStr, boost } },
        });
      } else {
        for (const [word, weight] of Object.entries(opts.wordRarity.words)) {
          clauses.push({
            constant_score: {
              filter: { match: { [`${field}.edge`]: word } },
              boost: boost * weight,
            },
          });
        }
        // JOIN: run-together names ("food bank near me" -> "Foodbank of
        // Central New York", "my free taxes" -> "MyFreeTaxes.com"). A join
        // covers its words, so it is worth their rarity together. This is the
        // shingle method (Elasticsearch `shingle` with `token_separator: ""`),
        // done in code so no index change is needed. Function words are not in
        // `words`, so they add 0. `.clean` is lowercase + asciifolding with the
        // standard tokenizer, so "MyFreeTaxes.com" is the token "myfreetaxes.com".
        for (const { join, words } of adjacentJoins(queryStr)) {
          const sum = words.reduce(
            (a, w) => a + (opts.wordRarity!.words[w] ?? 0),
            0,
          );
          if (sum <= 0) continue;
          clauses.push({
            constant_score: {
              filter: { prefix: { [`${field}.clean`]: join } },
              boost: boost * sum,
            },
          });
        }
        // SPLIT: the WordBreakSpellChecker method (Lucene), using the index's
        // own counts: "foodbank" -> "food bank".
        for (const split of opts.wordRarity.splits) {
          clauses.push({
            constant_score: {
              filter: { match_phrase: { [`${field}.clean`]: split.phrase } },
              boost: boost * split.idf,
            },
          });
        }
      }
    }
    if (opts.includePhrase) {
      clauses.push({
        match_phrase: { [`${field}.clean`]: { query: queryStr, boost } },
      });
      clauses.push({
        match_phrase_prefix: { [`${field}.clean`]: { query: queryStr, boost } },
      });
    }
    return clauses;
  }

  private buildLexicalShouldClauses(
    queryStr: string,
    wordRarity: WordRarity = null,
    v2 = false,
  ): QueryDslQueryContainer[] {
    // Phrase clauses on org name are noisy for single-token queries: "health"
    // would match every "X Health Center" even when its services are unrelated.
    // Exact + prefix on .lc are anchored to the start of the org name field and
    // are safe — single-token "rainbow" still finds "Rainbow House". Phrase
    // matching is enabled only for multi-token queries ("salvation army",
    // "american red cross of greater chicago").
    const isMultiToken =
      queryStr.trim().split(/\s+/).filter(Boolean).length >= 2;

    // organization.name is handled exclusively via the name tier below; see
    // GENERAL_RECALL_FIELDS for why it and organization.description are out.
    const generalFields = SearchUtilsService.GENERAL_RECALL_FIELDS;
    // A null word rarity (v1, failed lookup, no caller input) keeps them.
    const typoClauses = wordRarity?.typoClauses !== false;

    const recallClause: QueryDslQueryContainer = {
      multi_match: {
        operator: 'or',
        minimum_should_match: '2<75%',
        fields: generalFields,
        query: queryStr,
      },
    };
    const nestedRecallClause: QueryDslQueryContainer = {
      multi_match: {
        analyzer: 'standard',
        operator: 'or',
        minimum_should_match: '2<75%',
        fields: SearchUtilsService.NESTED_FIELDS_TO_QUERY,
        query: queryStr,
      },
    };

    return [
      // Top-level name: highest signal — edge-ngram + phrase on .clean
      ...this.buildNameTierClauses('name', BM25_NAME_BOOST, queryStr, {
        includePhrase: true,
        includeEdge: true,
        wordRarity,
      }),
      // Service name tier
      ...this.buildNameTierClauses(
        'service.name',
        BM25_SERVICE_NAME_BOOST,
        queryStr,
        { includePhrase: true },
      ),
      // Org name tier — phrase suppressed on single-token queries (see above)
      ...this.buildNameTierClauses(
        'organization.name',
        BM25_ORG_NAME_BOOST,
        queryStr,
        { includePhrase: isMultiToken },
      ),
      // General stemmed recall fallback on analyzed fields (low implicit boost)
      v2
        ? {
            dis_max: {
              queries: [
                recallClause,
                eligibilityContentWordsClause(queryStr, wordRarity),
              ],
            },
          }
        : recallClause,
      // SPLIT recall: lets "foodbank" score documents that say "food bank".
      // Membership is unchanged: the main query has minimum_should_match 0.
      // Plain BM25, no boost.
      ...(wordRarity?.splits ?? []).map((split): QueryDslQueryContainer => ({
        multi_match: {
          query: split.phrase,
          type: 'phrase',
          fields: generalFields,
        },
      })),
      // Typo tolerance belongs on the recall clause: the name tiers above are
      // phrase/prefix by design, and the use_references clause below is
      // curated, where an approximate match defeats the curation. Both typo
      // clauses are left out when the rarity gate says every content word of
      // the query is a real word (more than TYPO_GATE_MAX_DOCS documents).
      ...(typoClauses ? [fuzzyFallbackFor(recallClause)] : []),
      // Nested taxonomy name/description boost
      { nested: { path: 'taxonomies', query: nestedRecallClause } },
      ...(typoClauses
        ? [
            {
              nested: {
                path: 'taxonomies',
                query: fuzzyFallbackFor(nestedRecallClause),
              },
            },
          ]
        : []),
      // Nested taxonomy use_references (curated aliases) — dedicated higher
      // boost. "scouts" matches "Scouts"/"Girl Scouts"/"Scouting" on
      // PS-9800.8500 (Scouting Programs) and lifts it above generic hits.
      // score_mode: max so the best-matching alias entry drives the score.
      {
        nested: {
          path: 'taxonomies',
          query: {
            match: {
              'taxonomies.use_references': {
                query: queryStr,
                operator: 'or',
                minimum_should_match: '2<75%',
                boost: BM25_TAXONOMY_USE_REF_BOOST,
              },
            },
          },
          score_mode: 'max',
        },
      },
    ];
  }

  private buildScoreFunctions(
    queryVector: number[] | undefined,
    coords: number[] | undefined,
    distance: number,
    v2 = false,
  ): QueryDslFunctionScoreContainer[] {
    const functions: QueryDslFunctionScoreContainer[] = [];

    // NOTE: exact cosine runs over the full filtered population per query.
    // Fine under restrictive tenant+geo filters; for a broad tenant with no geo
    // filter it covers the whole index — candidate for a future knn pre-filter
    // or rescore window if tail latency becomes a concern.
    if (queryVector) {
      functions.push({
        script_score: {
          script: {
            // Math.max(0, ...) guards against negative cosine scores (which ES
            // rejects) without the +1.0 floor that was inflating every doc to
            // ~50–60 under boost_mode:sum and swamping the lexical name signal.
            source: "Math.max(0, cosineSimilarity(params.qv, 'embedding'))",
            params: { qv: queryVector },
          },
        },
        weight: VECTOR_SCORE_WEIGHT,
      });
    }

    if (coords) {
      const [lon, lat] = coords;
      const scaleMi = distance > 0 ? distance : GEO_DEFAULT_SCALE_MI;
      const scale = `${scaleMi}mi`;
      functions.push({
        // A decay function scores a document that lacks the field as 1, the
        // same as one at the origin. Without this filter a listing with no map
        // point got the full distance bonus (ISS-2755). With it, the listing
        // gets 0 from distance, except that a document matching no function
        // at all scores 1: with no embedding (browse, or the text-only
        // fallback) and no priority function (pinned mode top/ignore), a
        // listing with no point gets +1. See docs/location-search.md.
        filter: { exists: { field: 'location.point' } },
        gauss: {
          'location.point': {
            origin: { lat, lon },
            scale,
            offset: '0mi',
            decay: 0.5,
          },
        },
        weight: GEO_GAUSS_WEIGHT,
      });
      if (v2) {
        // v2: a service with no map point gets the distance score of a
        // service VIRTUAL_DISTANCE_IN_SCALES scales away, the same gauss
        // value, as a flat weight. v1 keeps 0 for these services.
        functions.push({
          filter: {
            bool: { must_not: [{ exists: { field: 'location.point' } }] },
          },
          weight: virtualDistanceWeight(),
        });
      }
    }

    return functions;
  }

  /**
   * `sort` picks the order, the query still decides membership (ISS-1367).
   * pinned/priority lead only when `pinned_resources_mode` is `top`; v2 with
   * a query passes `ignore` here and the pinned gate decides the lead.
   */
  private buildHybridSort(
    sortOption: SearchResourcesQueryDto['sort'],
    coords: number[] | undefined,
    pinnedMode: PinnedResourcesMode,
  ): SortCombinations[] {
    return SearchUtilsService.buildSortClause({
      fields: HYBRID_SORT_FIELDS,
      sortOption,
      coords,
      leadingTiers: [
        ...(pinnedMode === 'top'
          ? [
              { pinned: 'desc' } as SortCombinations,
              { priority: 'desc' } as SortCombinations,
            ]
          : []),
      ],
    });
  }

  /**
   * Locates the cutoff on **semantic and lexical relevance only**.
   *
   * Geography is deliberately absent from this query, and that is the whole
   * point of running a separate pass rather than reading scores off the main
   * one. In the fused hybrid score, `gauss(distance)` spans a 0–25 range that
   * manufactures discontinuities out of *distance*, not relevance — so an
   * elbow found there cuts on geography. That fails in both directions: dense
   * geographies get spurious cuts at distance cliffs, and sparse ones get no
   * cut at all because every result is far and the range compresses.
   *
   * It is also wrong on the merits. Someone rural may well drive 40 miles for
   * the right resource; how far a person will travel is their decision, made
   * through `distance`/`geo_type`, and it is not evidence that a resource is
   * irrelevant. Proximity stays a ranking signal and a filter. It never
   * decides what gets cut.
   *
   * Pinned resources carry their boost here regardless of
   * `pinned_resources_mode`, so a tenant's curated resources rank high in the
   * probe and survive the cut.
   */
  /**
   * One Elasticsearch search inside a named span (trace only, no metric
   * series), with the server-side `took` on the span.
   */
  private tracedSearch<TDocument>(operation: string, request: SearchRequest) {
    return withSpan(`elasticsearch ${operation}`, async (span) => {
      const response =
        await this.elasticsearchService.search<TDocument>(request);
      if (isPartialElasticsearchResult(response)) noteDegraded();
      span.setAttribute('downstream.took_ms', response.took);
      return response;
    });
  }

  private async probeRelevanceCutoff(args: {
    index: string;
    preference: string;
    queryStr: string;
    queryVector: number[] | undefined;
    predicted: PredictedTaxonomy[];
    filters: QueryDslQueryContainer[];
    pinnedMode: PinnedResourcesMode;
    wordRarity: WordRarity;
    keyword: boolean;
    /** Active needs; set only for v2 with the need boost active (option A). */
    needs?: NeedScore[];
    v2: boolean;
  }): Promise<{ keptIds: string[] | null; cutoff: RelevanceCutoffDto }> {
    const {
      index,
      preference,
      queryStr,
      queryVector,
      predicted,
      filters,
      pinnedMode,
      wordRarity,
      keyword,
      needs,
      v2,
    } = args;

    const should = [
      ...(queryStr && keyword
        ? this.buildLexicalShouldClauses(queryStr, wordRarity, v2)
        : []),
      ...this.buildTaxonomyBoostClauses(predicted, queryStr),
      ...(pinnedMode === 'ignore'
        ? []
        : [
            {
              constant_score: {
                filter: { term: { pinned: true } },
                boost: PINNED_SCORE_BOOST,
              },
            } as QueryDslQueryContainer,
          ]),
    ];

    // coords omitted on purpose — see the doc comment above.
    const scoreFunctions = this.buildScoreFunctions(queryVector, undefined, 0);

    const buildProbeQuery = (
      extraShould: QueryDslQueryContainer[],
      extraFilter?: QueryDslQueryContainer,
    ): QueryDslQueryContainer => {
      const innerBool: QueryDslQueryContainer = {
        bool: {
          minimum_should_match: 0,
          filter: extraFilter ? [...filters, extraFilter] : filters,
          should: [...should, ...extraShould],
        },
      };
      return scoreFunctions.length > 0
        ? {
            function_score: {
              query: innerBool,
              functions: scoreFunctions,
              score_mode: 'sum',
              boost_mode: 'sum',
            },
          }
        : innerBool;
    };

    /**
     * The rule needs three numbers — the top score, the top-20 score, and how
     * many results sit above a fraction of the top — and Elasticsearch answers
     * all of them without collecting documents. The head call returns the top
     * `CUTOFF_TOP_DOCS_FLOOR + 1` scores in one pass: rank 0 for `topScore`,
     * rank 20 for the clamp. `size: 0` with `min_score` returns a count in
     * about a millisecond over a 27,000-result population, where fetching a
     * 300-document window costs ~250ms and still cannot see a cut that lands
     * at 388.
     *
     * The threshold is `min(fraction × topScore, top-20 score)` — the clamp
     * guarantees the probe's own top-20 survive the cut, which is the metric
     * the fraction rule alone was measured to violate (Washington/Iowa Q3,
     * Santa Cruz Q4). When the clamped fraction leaves more survivors than
     * MAX_ENUMERATED_CUT, the fraction climbs the ladder and the first rung
     * that enumerates is applied; past the ladder the probe declines with
     * `cut_too_large` as before.
     *
     * Documents are fetched only once the cut is known to be worth making, so
     * the expensive call is proportional to the cut rather than to a fixed
     * window.
     *
     * `min_score` is inclusive, so a group of results tied exactly at the
     * threshold is kept or dropped whole — the boundary cannot split a tie.
     */
    // A private projection, not the response shape: the probe asks only for the
    // grouping key, so it must not borrow the public `SearchSource` DTO.
    type ProbeSource = { service_id?: string };
    const fraction = CUTOFF_FRACTION_OF_MAX;
    const minKeep = CUTOFF_MIN_KEEP_SERVICES;

    const headRequest = (query: QueryDslQueryContainer) => ({
      index,
      preference,
      size: CUTOFF_TOP_DOCS_FLOOR + 1,
      track_total_hits: true,
      _source: false as const,
      sort: ['_score'],
      query,
    });
    const totalOf = (res: {
      hits: { total?: number | { value: number } };
    }): number =>
      typeof res.hits.total === 'number'
        ? res.hits.total
        : (res.hits.total?.value ?? 0);

    let query: QueryDslQueryContainer;
    let matched: number;
    let topScore: number;
    // Clamp anchor: the score the probe's own top-20 ends at. Absent when the
    // matched set is smaller than the floor window — nothing to protect there.
    let s20: number | undefined;

    if (needs && needs.length > 0) {
      // Option A: with the need boost active the cut is made after the boost,
      // sized as a fraction of this probe's own unboosted top score (no
      // distance, so it does not depend on where the person is). The unboosted
      // head and the need-tagged head start together; the boosted top 21 is
      // computed here from both, so no separate own-top-score call waits in
      // front of the head.
      const taggedFilter: QueryDslQueryContainer = {
        bool: {
          should: needs.map((n) => ({
            rank_feature: { field: boostFeatureField(n), linear: {} },
          })),
          minimum_should_match: 1,
        },
      };
      type TaggedSource = {
        sune_need_weights?: Record<string, unknown>;
        sune_urgency_weights?: Record<string, unknown>;
      };
      const [baseHead, taggedHead] = await Promise.all([
        this.metrics.observeDownstream(
          'elasticsearch',
          'hybrid_cutoff_head',
          () =>
            this.tracedSearch<SearchSource>(
              'hybrid_cutoff_head',
              headRequest(buildProbeQuery([])),
            ),
        ),
        this.metrics
          .observeDownstream('elasticsearch', 'hybrid_cutoff_tagged_head', () =>
            this.tracedSearch<TaggedSource>('hybrid_cutoff_tagged_head', {
              index,
              preference,
              size: CUTOFF_TAGGED_HEAD_SIZE,
              track_total_hits: false,
              _source: needs.map(boostFeatureField),
              sort: ['_score'],
              query: buildProbeQuery([], taggedFilter),
            }),
          )
          // A failed tagged head leaves the probe unboosted, as a failed
          // own-top-score call did.
          .catch((error: Error) => {
            this.logger.warn(`Need boost skipped: ${error.message}`);
            return undefined;
          }),
      ]);

      // Membership does not change with should clauses (minimum_should_match
      // is 0), so the base total is the matched count of the boosted query.
      matched = totalOf(baseHead);
      const ownTop = baseHead.hits.hits[0]?._score ?? 0;

      if (ownTop > 0 && taggedHead) {
        const needShould = this.buildNeedBoostClauses(needs, ownTop);
        query = buildProbeQuery(needShould);
        const k = NEED_BOOST_FRACTION * ownTop;
        const base = new Map<string, number>();
        const boostOf = new Map<string, number>();
        for (const h of baseHead.hits.hits) {
          if (h._id !== undefined) base.set(h._id, h._score ?? 0);
        }
        for (const h of taggedHead.hits.hits) {
          if (h._id === undefined) continue;
          base.set(h._id, h._score ?? 0);
          let boost = 0;
          for (const n of needs) {
            boost +=
              this.needBoostValue(k, n) * this.boostWeightOf(h._source, n);
          }
          boostOf.set(h._id, boost);
        }
        const scores = [...base.entries()]
          .map(
            ([id, score]) =>
              score +
              (boostOf.get(id) ?? 0) * (1 - RANK_FEATURE_PRECISION_LOSS),
          )
          .sort((a, b) => b - a);
        topScore = scores[0] ?? 0;
        s20 =
          scores.length > CUTOFF_TOP_DOCS_FLOOR
            ? scores[CUTOFF_TOP_DOCS_FLOOR]
            : undefined;
      } else {
        // ownTop <= 0 (or no tagged head): no boost, the base head stands.
        query = buildProbeQuery([]);
        topScore = baseHead.hits.hits[0]?._score ?? 0;
        s20 =
          baseHead.hits.hits.length > CUTOFF_TOP_DOCS_FLOOR
            ? baseHead.hits.hits[CUTOFF_TOP_DOCS_FLOOR]?._score
            : undefined;
      }
    } else {
      query = buildProbeQuery([]);
      const head = await this.tracedSearch<SearchSource>(
        'hybrid_cutoff_head',
        headRequest(query),
      );
      matched = totalOf(head);
      topScore = head.hits.hits[0]?._score ?? 0;
      s20 =
        head.hits.hits.length > CUTOFF_TOP_DOCS_FLOOR
          ? head.hits.hits[CUTOFF_TOP_DOCS_FLOOR]?._score
          : undefined;
    }

    const decline = (
      reason: RelevanceCutoffDto['reason'],
      examined: number,
    ): { keptIds: null; cutoff: RelevanceCutoffDto } => ({
      keptIds: null,
      cutoff: {
        applied: false,
        reason,
        kept: matched,
        matched_before_cutoff: matched,
        cutoff_score: null,
        candidates_examined: examined,
      },
    });

    if (matched <= minKeep) return decline('below_min_keep', matched);
    if (topScore <= 0) return decline('no_elbow', 1);

    const thresholdFor = (f: number): number =>
      Math.min(f * topScore, s20 ?? Infinity);

    const countSurvivors = async (threshold: number): Promise<number> => {
      const counted = await this.tracedSearch<SearchSource>(
        'hybrid_cutoff_count',
        {
          index,
          preference,
          size: 0,
          track_total_hits: true,
          min_score: threshold,
          query,
        },
      );
      return typeof counted.hits.total === 'number'
        ? counted.hits.total
        : (counted.hits.total?.value ?? 0);
    };

    let threshold = thresholdFor(fraction);
    // One call returns the survivor count and, when there are at most
    // MAX_ENUMERATED_CUT, the survivors themselves (`size` is one past the
    // limit, so a full page proves there are too many). That drops the
    // separate count that used to wait in front of the kept fetch, the common
    // case. Same query, threshold and sort as the kept fetch, so the kept ids
    // are the ones the two-call form returned.
    const firstCut = await this.tracedSearch<ProbeSource>(
      'hybrid_cutoff_first_cut',
      {
        index,
        preference,
        size: MAX_ENUMERATED_CUT + 1,
        track_total_hits: true,
        min_score: threshold,
        _source: ['service_id'],
        sort: ['_score'],
        query,
      },
    );
    let survivors = totalOf(firstCut);
    let preKept: typeof firstCut.hits.hits | undefined =
      survivors <= MAX_ENUMERATED_CUT ? firstCut.hits.hits : undefined;

    // Nothing meaningful scored below the threshold: the distribution is flat
    // and the honest answer is to return everything. This is the case a strict
    // fraction cannot express, and a lax one can.
    if (survivors >= matched * MIN_CUT_REDUCTION)
      return decline('no_elbow', matched);
    // The two failure branches are provably disjoint: if survivors@0.2 exceed
    // MAX_ENUMERATED_CUT then rank 20 sits inside the survivors, so s20 >=
    // threshold and the clamp cannot bind on the ladder path; if the clamp
    // binds at the base fraction, survivors <= 20 + ties and the ladder never
    // runs.
    if (survivors > MAX_ENUMERATED_CUT) {
      // Every rung count goes out at once; the first rung in ladder order
      // that enumerates wins, the same one the sequential loop picked.
      const rungs = await Promise.all(
        CUTOFF_FRACTION_LADDER.map(async (f) => {
          const rungThreshold = thresholdFor(f);
          return {
            threshold: rungThreshold,
            survivors: await countSurvivors(rungThreshold),
          };
        }),
      );
      const ladder =
        rungs.find((r) => r.survivors <= MAX_ENUMERATED_CUT) ?? null;
      if (!ladder) return decline('cut_too_large', survivors);
      threshold = ladder.threshold;
      survivors = ladder.survivors;
      preKept = undefined;
    }

    const keptHits =
      preKept ??
      (
        await this.tracedSearch<ProbeSource>('hybrid_cutoff_kept', {
          index,
          preference,
          size: Math.max(survivors, 1),
          track_total_hits: false,
          min_score: threshold,
          _source: ['service_id'],
          sort: ['_score'],
          query,
        })
      ).hits.hits;

    let hits = keptHits;
    let cutoffScore = hits[hits.length - 1]?._score ?? null;
    const services = new Set(
      hits.map((h) => String(h._source?.service_id ?? h._id)),
    );

    // The floor is denominated in services, not documents: one provider's
    // branches must not fill every slot while other providers are cut.
    if (services.size < minKeep) {
      const widened = await this.tracedSearch<ProbeSource>(
        'hybrid_cutoff_widened',
        {
          index,
          preference,
          size: SERVICE_FLOOR_WINDOW,
          track_total_hits: false,
          _source: ['service_id'],
          sort: ['_score'],
          query,
        },
      );
      const seen = new Set<string>();
      const take: typeof widened.hits.hits = [];
      for (const hit of widened.hits.hits) {
        seen.add(String(hit._source?.service_id ?? hit._id));
        take.push(hit);
        if (seen.size >= minKeep) break;
      }
      if (take.length >= matched) return decline('below_min_keep', matched);
      hits = take;
      cutoffScore = take[take.length - 1]?._score ?? null;
    }

    const keptIds = hits
      .map((h) => h._id)
      .filter((id): id is string => typeof id === 'string');

    if (keptIds.length === 0 || keptIds.length >= matched)
      return decline('no_elbow', matched);

    return {
      keptIds,
      cutoff: {
        applied: true,
        reason: null,
        kept: keptIds.length,
        matched_before_cutoff: matched,
        cutoff_score: cutoffScore,
        candidates_examined: survivors,
      },
    };
  }

  /**
   * Top base score for the need boost: the same query as the main request,
   * without the need clauses, asking for one hit.
   */
  private async fetchNeedBoostTopScore(args: {
    index: string;
    preference: string;
    queryStr: string;
    queryVector: number[] | undefined;
    predicted: PredictedTaxonomy[];
    filters: QueryDslQueryContainer[];
    coords: number[] | undefined;
    distance: number;
    pinnedMode: PinnedResourcesMode;
    wordRarity: WordRarity;
    keyword: boolean;
    v2: boolean;
  }): Promise<number> {
    const { index, preference, ...queryArgs } = args;
    return this.fetchTopScore('hybrid_need_boost_top_score', {
      index,
      preference,
      query: this.buildHybridScoredQuery(queryArgs),
    });
  }

  /**
   * v2 pinned gate (Lucas 2026-11-18; 2026-12-09 option B). One request,
   * size 0: the main summed query's score (lexical, taxonomy, vector and the
   * distance functions; no pinned bonus). Returns pinned ids whose
   * relevance reaches PINNED_GATE_FRACTION x the best non-pinned relevance.
   * Never rejects: on error [] (no pinned bonus).
   */
  private async fetchPinnedGate(
    args: GateArgs,
    seat?: BatchSeat,
  ): Promise<PinnedGate> {
    try {
      const shared = seat?.batch.gate.join(seat.party, args);
      if (shared) return await shared;
      const response = await this.searchGate(args, {});
      return this.readGate(args, response.aggregations);
    } catch (error) {
      this.logger.warn(`Pinned gate skipped: ${(error as Error).message}`);
      return { ids: [] };
    }
  }

  private buildGateQuery(args: GateArgs): QueryDslQueryContainer {
    const {
      queryStr,
      queryVector,
      predicted,
      filters,
      wordRarity,
      keyword,
      coords,
      distance,
      v2,
    } = args;
    const innerBool: QueryDslQueryContainer = {
      bool: {
        minimum_should_match: 0,
        filter: filters,
        should: [
          ...(queryStr && keyword
            ? this.buildLexicalShouldClauses(queryStr, wordRarity, true)
            : []),
          ...this.buildTaxonomyBoostClauses(predicted, queryStr),
        ],
      },
    };
    const scoreFunctions = this.buildScoreFunctions(
      queryVector,
      coords,
      distance,
      v2,
    );
    const query: QueryDslQueryContainer =
      scoreFunctions.length > 0
        ? {
            function_score: {
              query: innerBool,
              functions: scoreFunctions,
              score_mode: 'sum',
              boost_mode: 'sum',
            },
          }
        : innerBool;

    return query;
  }

  private searchGate(
    args: GateArgs,
    more: Record<string, QueryDslQueryContainer[]>,
  ) {
    const { index, preference, outlines } = args;
    const sides = {
      pinned: {
        filter: { term: { pinned: true } },
        aggs: {
          top: {
            top_hits: {
              size: PINNED_GATE_MAX_HITS,
              _source: outlines
                ? ['location.point', ...SERVICE_KEY_SOURCE]
                : SERVICE_KEY_SOURCE,
            },
          },
        },
      },
      other: {
        filter: { bool: { must_not: [{ term: { pinned: true } }] } },
        aggs: { top: { top_hits: { size: 1, _source: false } } },
      },
    };
    const extras = Object.fromEntries(
      Object.entries(more).map(([name, filter]) => [
        name,
        { filter: { bool: { filter } }, aggs: sides },
      ]),
    );
    const query = this.buildGateQuery(args);
    return this.metrics.observeDownstream(
      'elasticsearch',
      'hybrid_pinned_gate',
      () =>
        this.elasticsearchService.search({
          index,
          preference,
          size: 0,
          track_total_hits: false,
          query,
          aggs: { ...sides, ...extras },
        }),
    );
  }

  private readGate(args: GateArgs, raw: unknown): PinnedGate {
    const { outlines, keysOut, fraction } = args;
    type GateAgg = {
      top?: {
        hits?: {
          hits?: {
            _id?: string;
            _score?: number | null;
            _source?: { location?: { point?: unknown } };
          }[];
        };
      };
    };
    const aggregations = raw as
      { pinned?: GateAgg; other?: GateAgg } | undefined;
    const pinnedRaw = (aggregations?.pinned?.top?.hits?.hits ?? []).filter(
      (h) => typeof h._id === 'string',
    );
    for (const h of pinnedRaw) {
      keysOut.set(h._id as string, serviceKeyOf(h._id as string, h._source));
    }
    const pinnedHits = pinnedRaw.map((h) => ({
      id: h._id as string,
      score: h._score ?? 0,
    }));
    const topOther = aggregations?.other?.top?.hits?.hits?.[0]?._score ?? 0;
    const gated = selectGatedPinnedIds(pinnedHits, topOther, fraction);
    this.logger.debug(
      `Pinned gate: pinned hits=${pinnedHits.length}, top other=${topOther}, gated=${gated.length}`,
    );
    if (!outlines) return { ids: gated };
    const wanted = new Set(gated);
    const outlineMeters = new Map<string, number>();
    for (const hit of aggregations?.pinned?.top?.hits?.hits ?? []) {
      const point = lonLatOf(hit._source?.location?.point);
      if (hit._id !== undefined && wanted.has(hit._id) && point) {
        outlineMeters.set(
          hit._id,
          milesToOutlines(point, outlines) * METERS_PER_MILE,
        );
      }
    }
    return { ids: gated, outlineMeters };
  }

  private async runGateBatch(
    requests: ReadonlyMap<number, GateArgs>,
  ): Promise<Map<number, PinnedGate>> {
    const { base, folded, alone } = foldable(
      requests,
      (r) => r.filters,
      (request) => ({
        ...request,
        filters: undefined,
        wordRarity: undefined,
        rarity: this.buildGateQuery({ ...request, filters: [] }),
      }),
    );
    const out = new Map<number, PinnedGate>();
    const named = Object.fromEntries(
      [...folded]
        .filter(([, extra]) => extra.length > 0)
        .map(([party, extra]) => [`tab${party}`, extra]),
    );
    const response = await this.searchGate(base, named);
    const aggregations = response.aggregations as Record<string, unknown>;
    for (const [party, extra] of folded) {
      out.set(
        party,
        this.readGate(
          requests.get(party)!,
          extra.length > 0 ? aggregations?.[`tab${party}`] : aggregations,
        ),
      );
    }
    await Promise.all(
      alone.map(async (party) => {
        const args = requests.get(party)!;
        out.set(party, await this.fetchPinnedGate(args));
      }),
    );
    return out;
  }

  /** Top score of a query (one hit, no source); 0 when absent or on error. */
  private async fetchTopScore(
    operation: string,
    args: { index: string; preference: string; query: QueryDslQueryContainer },
  ): Promise<number> {
    const { index, preference, query } = args;
    try {
      const response = await this.metrics.observeDownstream(
        'elasticsearch',
        operation,
        () =>
          this.elasticsearchService.search({
            index,
            preference,
            size: 1,
            _source: false,
            track_total_hits: false,
            sort: ['_score'],
            query,
          }),
      );
      const topScore = response.hits.hits[0]?._score ?? 0;
      if (topScore <= 0) {
        this.logger.warn('Need boost skipped: no top base score');
        return 0;
      }
      return topScore;
    } catch (error) {
      this.logger.warn(`Need boost skipped: ${(error as Error).message}`);
      return 0;
    }
  }

  /**
   * The rank_feature boost of one need. The one place that sizes it, used by
   * the boost clauses and by the probe's client-side top-21 computation, so
   * the two cannot drift.
   */
  private needBoostValue(k: number, need: NeedScore): number {
    return k * termWeight(need) * boostFactor(need);
  }

  /** The weight a service document carries for a boost term; 0 when it has none. */
  private boostWeightOf(
    source:
      | {
          sune_need_weights?: Record<string, unknown>;
          sune_urgency_weights?: Record<string, unknown>;
        }
      | undefined,
    n: NeedScore,
  ): number {
    return Number(source?.[boostGroupOf(n)]?.[n.code]) || 0;
  }

  /** One rank_feature clause per need, sized by `needBoostValue`. */
  private needRankFeatureClauses(
    needs: NeedScore[],
    k: number,
  ): QueryDslQueryContainer[] {
    return needs.map((need) => ({
      rank_feature: {
        field: boostFeatureField(need),
        linear: {},
        boost: this.needBoostValue(k, need),
      },
    }));
  }

  private buildNeedBoostClauses(
    needs: NeedScore[],
    topScore: number,
  ): QueryDslQueryContainer[] {
    return this.needRankFeatureClauses(needs, NEED_BOOST_FRACTION * topScore);
  }

  private buildHybridQuery(args: {
    index: string;
    preference: string;
    queryStr: string;
    queryVector: number[] | undefined;
    predicted: PredictedTaxonomy[];
    filters: QueryDslQueryContainer[];
    coords: number[] | undefined;
    distance: number;
    page: number;
    limit: number;
    window?: { from: number; size: number };
    aggs?: Aggregations;
    pinnedMode: PinnedResourcesMode;
    sort: SearchResourcesQueryDto['sort'];
    /** They lead the pages in this order, whatever the sort and the filters. */
    leadIds: string[];
    extraShould?: QueryDslQueryContainer[];
    wordRarity: WordRarity;
    keyword: boolean;
    fusedIds?: string[];
    /** With `fusedIds`: the page is in the fused order (sort relevance). */
    orderedByFusion?: boolean;
    /** With `fusedIds`: they lead the page, and nothing is filtered out. */
    fusionOnlyOrders?: boolean;
    gatedPinnedIds?: string[];
    selectedNeeds?: string[];
    v2: boolean;
  }): SearchRequest {
    const {
      index,
      preference,
      queryStr,
      queryVector,
      predicted,
      filters,
      coords,
      distance,
      page,
      limit,
      window,
      aggs,
      pinnedMode,
      sort: sortOption,
      leadIds,
      extraShould,
      wordRarity,
      keyword,
      fusedIds,
      orderedByFusion,
      fusionOnlyOrders,
      gatedPinnedIds,
      selectedNeeds,
      v2,
    } = args;

    const sort = this.buildHybridSort(sortOption, coords, pinnedMode);
    const pinnedIds = fusedIds?.length && orderedByFusion ? fusedIds : leadIds;
    const ranksByScore = sort.includes('_score');

    // The kept set (fusion): the page is the ids filter, ordered by the fused
    // ranking (pinned query; every kept doc is pinned, so no scoring clauses)
    // or by the sort clause. Totals, facets and paging then follow the kept
    // set, and a page past it has no hits.
    const keptFilter =
      fusedIds && fusedIds.length > 0 && !fusionOnlyOrders
        ? { bool: { filter: [...filters, { ids: { values: fusedIds } }] } }
        : undefined;
    const esQuery =
      keptFilter ??
      this.buildHybridScoredQuery({
        queryStr,
        queryVector,
        predicted,
        filters,
        coords,
        distance,
        pinnedMode,
        extraShould,
        wordRarity,
        keyword,
        v2,
        gatedPinnedIds,
      });
    // The leading ids sort by their pinned score. One score for all the others
    // leaves their order to the asked sort.
    const organic = ranksByScore
      ? esQuery
      : { constant_score: { filter: esQuery } };

    return {
      index,
      preference,
      from: window?.from ?? (page - 1) * limit,
      size: window?.size ?? limit,
      track_total_hits: true,
      _source: this.hybridSourceExcludes(),
      ...(selectedNeeds && selectedNeeds.length > 0
        ? {
            script_fields: {
              matched_needs: buildMatchedNeedsField(selectedNeeds),
            },
          }
        : {}),
      aggs,
      // The `pinned` query is free under the Basic license. It keeps the
      // fused order of the kept ids.
      query:
        pinnedIds.length > 0
          ? { pinned: { ids: pinnedIds, organic } }
          : esQuery,
      sort: leadIds.length > 0 ? ['_score', ...sort] : sort,
    };
  }

  private buildHybridScoredQuery(args: {
    queryStr: string;
    queryVector: number[] | undefined;
    predicted: PredictedTaxonomy[];
    filters: QueryDslQueryContainer[];
    coords: number[] | undefined;
    distance: number;
    pinnedMode: PinnedResourcesMode;
    extraShould?: QueryDslQueryContainer[];
    wordRarity: WordRarity;
    keyword: boolean;
    v2: boolean;
    /** v2 pinned gate: pinned ids that lead on the summed path. */
    gatedPinnedIds?: string[];
  }): QueryDslQueryContainer {
    const {
      queryStr,
      queryVector,
      predicted,
      filters,
      coords,
      distance,
      pinnedMode,
      extraShould,
      wordRarity,
      keyword,
      v2,
      gatedPinnedIds,
    } = args;

    // Browse mode (empty query): omit lexical should clauses; filters + vector +
    // geo + taxonomy boosts still produce a valid ranked, counted, paginated set.
    const lexicalShould =
      queryStr && keyword
        ? this.buildLexicalShouldClauses(queryStr, wordRarity, v2)
        : [];
    const taxonomyShould = this.buildTaxonomyBoostClauses(predicted, queryStr);
    // When pinned_resources_mode is `boost`, pinned becomes a small additive
    // score contribution (constant_score) instead of a hard sort tier. When it
    // is `top`, the hard sort tiers handle ordering. When `ignore`, neither is
    // applied. v2 with a query passes `ignore` and uses the pinned gate
    // (gatedPinnedIds) instead.

    this.logger.debug(`Pinned resources mode: ${pinnedMode}`);

    const pinnedShould: QueryDslQueryContainer[] =
      pinnedMode === 'boost'
        ? [
            {
              constant_score: {
                filter: { term: { pinned: true } },
                boost: PINNED_SCORE_BOOST,
              },
            },
          ]
        : [];
    const should = [
      ...lexicalShould,
      ...taxonomyShould,
      ...pinnedShould,
      ...(extraShould ?? []),
      ...(gatedPinnedIds && gatedPinnedIds.length > 0
        ? [
            {
              constant_score: {
                filter: { ids: { values: gatedPinnedIds } },
                boost: PINNED_GATE_TIER_BOOST,
              },
            } as QueryDslQueryContainer,
          ]
        : []),
    ];

    const scoreFunctions = this.buildScoreFunctions(
      queryVector,
      coords,
      distance,
      v2,
    );

    if (pinnedMode === 'boost') {
      // priority (integer, higher = more important) as a small score boost.
      scoreFunctions.push({
        field_value_factor: {
          field: 'priority',
          factor: PRIORITY_SCORE_WEIGHT,
          modifier: 'none',
          missing: 0,
        },
      });
    }

    // When there are no scoring functions (browse with no coords and no vector),
    // emit a plain bool so ES doesn't receive an empty function_score.
    const innerBool: QueryDslQueryContainer = {
      bool: {
        // Intentional: filters define the matched population; should clauses
        // and functions only rank. Do NOT set to 1.
        minimum_should_match: 0,
        filter: filters,
        should,
      },
    };

    const esQuery: QueryDslQueryContainer =
      scoreFunctions.length > 0
        ? {
            function_score: {
              query: innerBool,
              functions: scoreFunctions,
              score_mode: 'sum',
              boost_mode: 'sum',
            },
          }
        : innerBool;

    return esQuery;
  }

  /** The tenant's alias when it has one, else the shared index (`resolveHybridIndex`). */
  private resolveHybridIndex(tenantId: string, lang: string): Promise<string> {
    return resolveTenantHybridIndex(
      {
        elasticsearch: this.elasticsearchService,
        cache: this.requestCacheService,
        metrics: this.metrics,
        logger: this.logger,
        aliasCheckLimitMs: this.aliasCheckLimitMs,
      },
      tenantId,
      lang,
    );
  }
}
