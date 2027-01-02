import {
  QueryDslFunctionScoreContainer,
  QueryDslQueryContainer,
  SortCombinations,
} from '@elastic/elasticsearch/lib/api/types';
import { PinnedResourcesMode } from 'src/cms-config/types/search-config-cache';
import { SearchResourcesQueryDto } from '../../dto/search-query.dto';
import {
  HYBRID_SORT_FIELDS,
  SearchUtilsService,
} from '../../search-utils.service';
import { PINNED_GATE_TIER_BOOST } from './pinned-gate';
import { buildLexicalShouldClauses } from './word-query';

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

/**
 * The distance score a service with no map point gets in v2: the gauss value
 * of a service VIRTUAL_DISTANCE_IN_SCALES scales away, 25 x 0.5^(k^2). With
 * k = 1 it is 12.5 at every scale.
 */
export function virtualDistanceWeight(): number {
  return GEO_GAUSS_WEIGHT * Math.pow(0.5, VIRTUAL_DISTANCE_IN_SCALES ** 2);
}

// When a tenant sets `pinned_resources_mode` to `boost`, pinned/priority stop
// being hard sort tiers and become small score contributions instead (so a
// large pinned pool no longer floods the first pages). Tune these like the
// other weights.
export const PINNED_SCORE_BOOST = 5;
const PRIORITY_SCORE_WEIGHT = 1;

/**
 * `words`: idf weight per query content word. `splits`: run-together words
 * the index itself says are usually written as two words ("foodbank" ->
 * "food bank"), with the idf of the split phrase. `null` = unknown, keep the
 * flat name match. `{ words: {}, splits: [] }` = no content words, the name
 * edge tier adds nothing.
 */
export type WordRarity = {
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

export interface PredictedTaxonomy {
  code: string;
  name: string;
  score: number;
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
export function buildHardTaxonomyScopeFilter(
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
export function buildTaxonomyBoostClauses(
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
            BASE_TAXONOMY_BOOST * lengthScale * sc.score * (1 + 0.5 / (1 + i)),
        },
      },
      score_mode: 'max',
    },
  }));
}

export function buildScoreFunctions(
  queryVector: number[] | undefined,
  coords: number[] | undefined,
  distance: number,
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
  }

  return functions;
}

/**
 * `sort` picks the order, the query still decides membership (ISS-1367).
 * pinned/priority lead only when `pinned_resources_mode` is `top`; v2 with
 * a query passes `ignore` here and the pinned gate decides the lead.
 */
export function buildHybridSort(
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

export function scoredQuery({
  filter,
  should,
  functions,
}: {
  filter: QueryDslQueryContainer[];
  should: QueryDslQueryContainer[];
  functions: QueryDslFunctionScoreContainer[];
}): QueryDslQueryContainer {
  const bool: QueryDslQueryContainer = {
    bool: {
      // Intentional: filters define the matched population; should clauses
      // and functions only rank. Do NOT set to 1.
      minimum_should_match: 0,
      filter,
      should,
    },
  };
  // When there are no scoring functions (browse with no coords and no vector),
  // emit a plain bool so ES doesn't receive an empty function_score.
  return functions.length > 0
    ? {
        function_score: {
          query: bool,
          functions,
          score_mode: 'sum',
          boost_mode: 'sum',
        },
      }
    : bool;
}

export function buildHybridScoredQuery(args: {
  queryStr: string;
  predicted: PredictedTaxonomy[];
  filters: QueryDslQueryContainer[];
  scoreFunctions: QueryDslFunctionScoreContainer[];
  pinnedMode: PinnedResourcesMode;
  extraShould?: QueryDslQueryContainer[];
  wordRarity: WordRarity;
  readsEligibility?: boolean;
  /** Pinned ids that lead on the summed path. */
  gatedPinnedIds?: string[];
}): QueryDslQueryContainer {
  const {
    queryStr,
    predicted,
    filters,
    pinnedMode,
    extraShould,
    wordRarity,
    readsEligibility,
    gatedPinnedIds,
  } = args;

  // Browse mode (empty query): omit lexical should clauses; filters + vector +
  // geo + taxonomy boosts still produce a valid ranked, counted, paginated set.
  const lexicalShould = queryStr
    ? buildLexicalShouldClauses(queryStr, wordRarity, readsEligibility)
    : [];
  const taxonomyShould = buildTaxonomyBoostClauses(predicted, queryStr);
  // When pinned_resources_mode is `boost`, pinned becomes a small additive
  // score contribution (constant_score) instead of a hard sort tier. When it
  // is `top`, the hard sort tiers handle ordering. When `ignore`, neither is
  // applied. v2 with a query passes `ignore` and uses the pinned gate
  // (gatedPinnedIds) instead.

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

  // priority (integer, higher = more important) as a small score boost.
  const priority: QueryDslFunctionScoreContainer[] =
    pinnedMode === 'boost'
      ? [
          {
            field_value_factor: {
              field: 'priority',
              factor: PRIORITY_SCORE_WEIGHT,
              modifier: 'none',
              missing: 0,
            },
          },
        ]
      : [];
  const functions = [...args.scoreFunctions, ...priority];

  return scoredQuery({ filter: filters, should, functions });
}

/** The same with a distance score for a service that has no map point. */
export function buildScoreFunctionsWithVirtual(
  queryVector: number[] | undefined,
  coords: number[] | undefined,
  distance: number,
): QueryDslFunctionScoreContainer[] {
  return [
    ...buildScoreFunctions(queryVector, coords, distance),
    ...(coords
      ? [
          {
            filter: {
              bool: { must_not: [{ exists: { field: 'location.point' } }] },
            },
            weight: virtualDistanceWeight(),
          },
        ]
      : []),
  ];
}
