import type { QueryDslQueryContainer } from '@elastic/elasticsearch/lib/api/types';

import type { ListScores } from './fused-cut';

export const JUDGE_LIMIT = 10_000;

export const MEANING_PAGE = 1000;

const CLOSENESS = 'closeness';
const CLOSENESS_SCALE = 0.000001;

type Row = {
  _id?: string | null;
  _score?: number | null;
  matched_queries?: string[] | Record<string, number>;
};

export const isCutShort = (rows: number): boolean => rows >= JUDGE_LIMIT;

/** Makes every row of `query` carry its closeness in meaning, at a weight too small to move it. */
export const withCloseness = (
  query: QueryDslQueryContainer,
  queryVector: number[] | undefined,
): QueryDslQueryContainer =>
  queryVector
    ? {
        bool: {
          must: [query],
          should: [
            {
              script_score: {
                _name: CLOSENESS,
                query: { match_all: {} },
                script: {
                  source: `${CLOSENESS_SCALE.toFixed(6)} * Math.max(0, cosineSimilarity(params.qv, 'embedding'))`,
                  params: { qv: queryVector },
                },
              },
            },
          ],
        },
      }
    : query;

const closenessOf = (row: Row): number | undefined => {
  const named = row.matched_queries;
  if (!named || Array.isArray(named)) return undefined;
  const score = named[CLOSENESS];
  return score === undefined ? undefined : score / CLOSENESS_SCALE;
};

export const withRowCloseness = (
  meaning: ListScores,
  rows: readonly Row[],
): ListScores => {
  const scores = new Map(meaning.scores);
  for (const row of rows) {
    const closeness = closenessOf(row);
    if (row._id && closeness !== undefined && !scores.has(row._id)) {
      scores.set(row._id, closeness);
    }
  }
  return { ...meaning, scores };
};

/**
 * Reads the meaning judge page by page while the last row is still at or above
 * `line`, as a share of the best row. `size` is what was asked for in total.
 */
export const readMeaningRows = async <T extends Row>(
  fetchPage: (from: number) => Promise<{ hits: T[]; partial: boolean }>,
  line: number,
): Promise<{
  hits: T[];
  size: number;
  partial: boolean;
  cutShort: boolean;
}> => {
  const hits: T[] = [];
  for (let from = 0; ; from += MEANING_PAGE) {
    const page = await fetchPage(from);
    hits.push(...page.hits);
    const size = from + MEANING_PAGE;
    const full = page.hits.length >= MEANING_PAGE;
    const top = hits[0]?._score ?? 0;
    const lastPasses = (hits[hits.length - 1]?._score ?? 0) >= line * top;
    const readOn = full && !page.partial && lastPasses;
    if (!readOn || size >= JUDGE_LIMIT) {
      return { hits, size, partial: page.partial, cutShort: readOn };
    }
  }
};
