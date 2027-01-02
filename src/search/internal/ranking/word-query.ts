import { QueryDslQueryContainer } from '@elastic/elasticsearch/lib/api/types';
import { fuzzyFallbackFor } from '../text-matching/fuzzy-match';
import { adjacentJoins } from '../text-matching/word-rarity';
import { SearchUtilsService } from '../../search-utils.service';
import type { WordRarity } from './summed-score';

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
function buildNameTierClauses(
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

export function buildLexicalShouldClauses(
  queryStr: string,
  wordRarity: WordRarity = null,
  readsEligibility = false,
): QueryDslQueryContainer[] {
  // Phrase clauses on org name are noisy for single-token queries: "health"
  // would match every "X Health Center" even when its services are unrelated.
  // Exact + prefix on .lc are anchored to the start of the org name field and
  // are safe — single-token "rainbow" still finds "Rainbow House". Phrase
  // matching is enabled only for multi-token queries ("salvation army",
  // "american red cross of greater chicago").
  const isMultiToken = queryStr.trim().split(/\s+/).filter(Boolean).length >= 2;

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
    ...buildNameTierClauses('name', BM25_NAME_BOOST, queryStr, {
      includePhrase: true,
      includeEdge: true,
      wordRarity,
    }),
    // Service name tier
    ...buildNameTierClauses('service.name', BM25_SERVICE_NAME_BOOST, queryStr, {
      includePhrase: true,
    }),
    // Org name tier — phrase suppressed on single-token queries (see above)
    ...buildNameTierClauses(
      'organization.name',
      BM25_ORG_NAME_BOOST,
      queryStr,
      { includePhrase: isMultiToken },
    ),
    // General stemmed recall fallback on analyzed fields (low implicit boost)
    readsEligibility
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
