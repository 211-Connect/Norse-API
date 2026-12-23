import { QueryDslQueryContainer } from '@elastic/elasticsearch/lib/api/types';
import { serviceKeyOf } from '../ranking/service-dedupe';

export const RESULT_LISTS = ['best', 'all'] as const;
export type ResultList = (typeof RESULT_LISTS)[number];

/** The least evidence a service needs for each list, as a share of the best closeness in meaning. */
export const EVIDENCE_LINES: Record<ResultList, number> = {
  best: 0.96,
  all: 0.88,
};

/** What a yes of each judge adds. `held` passes every line: the first services of the ranking and a named organization. */
export const EVIDENCE_MARKS = {
  need: 0.15,
  topic: 0.1,
  word: 0.03,
  held: 1,
} as const;

export const EVIDENCE_LIST_SIZE = 300;
export const EVIDENCE_HELD_SERVICES = 20;
export const EVIDENCE_READ_LIMIT = 10_000;
export const EVIDENCE_LIMITS: Record<ResultList, number> = {
  best: 500,
  all: EVIDENCE_READ_LIMIT,
};

/** Locations of one service differ a little in text; the read goes this far under the line to bring them all. */
const OTHER_LOCATIONS_MARGIN = 0.08;

export type EvidenceRow = {
  id: string;
  key: string;
  evidence: number;
  source: unknown;
};

/** The services of one list. The need lists of a request read the same one. */
export type EvidenceCut = {
  list: ResultList;
  line: number;
  keys: string[];
  /** All only: the services of Best, which open All. */
  leadKeys?: ReadonlySet<string>;
  rows: EvidenceRow[];
  examined: number;
};

const mark = (
  name: keyof typeof EVIDENCE_MARKS,
  anyOf: QueryDslQueryContainer[],
): QueryDslQueryContainer[] =>
  anyOf.length === 0
    ? []
    : [
        {
          constant_score: {
            _name: name,
            boost: EVIDENCE_MARKS[name],
            filter: { bool: { should: anyOf, minimum_should_match: 1 } },
          },
        },
      ];

export function evidenceQuery(args: {
  filters: QueryDslQueryContainer[];
  queryVector: number[];
  topCloseness: number;
  line: number;
  lexical: QueryDslQueryContainer[];
  topicCodes: string[];
  needCodes: string[];
  held: QueryDslQueryContainer[];
}): QueryDslQueryContainer {
  const { topicCodes, needCodes } = args;
  return {
    script_score: {
      query: {
        bool: {
          filter: args.filters,
          should: [
            ...mark(
              'need',
              needCodes.length > 0
                ? [{ terms: { sune_needs: needCodes } }]
                : [],
            ),
            ...mark(
              'topic',
              topicCodes.length > 0
                ? [
                    {
                      nested: {
                        path: 'taxonomies',
                        query: { terms: { 'taxonomies.code': topicCodes } },
                      },
                    },
                  ]
                : [],
            ),
            ...mark('word', args.lexical),
            ...mark('held', args.held),
          ],
          minimum_should_match: 0,
        },
      },
      script: {
        source:
          "_score + Math.max(0, cosineSimilarity(params.qv, 'embedding')) / params.top",
        params: { qv: args.queryVector, top: args.topCloseness },
      },
      min_score: args.line - OTHER_LOCATIONS_MARGIN,
    },
  };
}

type EvidenceHit = {
  _id?: string | null;
  _score?: number | null;
  _source?: unknown;
  matched_queries?: unknown;
};

/** `sune_needs` holds tags under label weight too; `hasNeedLabel` reads the weight, so such a tag gives no mark. */
export function toEvidenceRows(
  hits: EvidenceHit[],
  hasNeedLabel: (source: unknown) => boolean,
): EvidenceRow[] {
  return hits.flatMap((hit) => {
    if (typeof hit._id !== 'string' || typeof hit._score !== 'number') {
      return [];
    }
    const marked =
      Array.isArray(hit.matched_queries) &&
      hit.matched_queries.includes('need');
    return [
      {
        id: hit._id,
        key: serviceKeyOf(hit._id, hit._source),
        evidence:
          marked && !hasNeedLabel(hit._source)
            ? hit._score - EVIDENCE_MARKS.need
            : hit._score,
        source: hit._source,
      },
    ];
  });
}

export function keptByEvidence(args: {
  order: readonly string[];
  rows: readonly EvidenceRow[];
  line: number;
  limit?: number;
}): string[] {
  const best = new Map<string, number>();
  for (const { key, evidence } of args.rows) {
    best.set(key, Math.max(evidence, best.get(key) ?? 0));
  }
  const byEvidence = [...best].sort(([, a], [, b]) => b - a);
  return [...new Set([...args.order, ...byEvidence.map(([key]) => key)])]
    .filter((key) => (best.get(key) ?? 0) >= args.line)
    .slice(0, args.limit);
}

/** A stable split: the leading services first, each part in the order it had. */
export function leadingFirst(
  order: readonly string[],
  lead: ReadonlySet<string>,
): string[] {
  return [
    ...order.filter((key) => lead.has(key)),
    ...order.filter((key) => !lead.has(key)),
  ];
}
