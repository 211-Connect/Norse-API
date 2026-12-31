import {
  AggregationsStringTermsAggregate,
  QueryDslQueryContainer,
  SearchRequest,
} from '@elastic/elasticsearch/lib/api/types';

type TermsRead = { terms: { field: string; size: number } };
/** Per facet key: the terms aggregations that list its values, by aggregation name. */
export type FacetValueReads = Record<string, Record<string, TermsRead>>;

type FacetHit = {
  _id?: string | null;
  fields?: Record<string, unknown>;
  matched_queries?: unknown;
};

/**
 * Elasticsearch counts documents (locations) and has no service key, so this
 * reads the facet values of every location; `countTermsPerService` counts them.
 */
export function serviceFacetsRead(args: {
  values: FacetValueReads;
  labels: Record<string, TermsRead>;
  groups: Record<string, QueryDslQueryContainer[]>;
  ids: string[];
}): SearchRequest {
  const { values, labels, groups, ids } = args;
  return {
    size: ids.length,
    _source: false,
    track_total_hits: false,
    docvalue_fields: Object.values(values).flatMap((reads) =>
      Object.values(reads).map((read) => read.terms.field),
    ),
    query: {
      bool: {
        filter: [{ ids: { values: ids } }],
        should: Object.entries(groups)
          .filter(([, clauses]) => clauses.length > 0)
          .map(([facet, clauses]) => ({
            bool: { filter: clauses, _name: facet },
          })),
        minimum_should_match: 0,
      },
    },
    aggs: labels,
  };
}

/** The same shape as Elasticsearch terms aggregations, counted in services. */
export function countTermsPerService(args: {
  values: FacetValueReads;
  hits: FacetHit[];
  keyOf: (id: string) => string;
  filteredFacets: string[];
}): Record<string, AggregationsStringTermsAggregate> {
  const { values, hits, keyOf, filteredFacets } = args;
  const out: Record<string, AggregationsStringTermsAggregate> = {};
  for (const [facet, reads] of Object.entries(values)) {
    const others = filteredFacets.filter((name) => name !== facet);
    const counted = hits.filter((hit) => {
      const matched = Array.isArray(hit.matched_queries)
        ? hit.matched_queries
        : [];
      return others.every((name) => matched.includes(name));
    });
    for (const [name, { terms }] of Object.entries(reads)) {
      const services = new Map<string, Set<string>>();
      for (const hit of counted) {
        const held = hit.fields?.[terms.field];
        for (const value of Array.isArray(held) ? (held as string[]) : []) {
          const keys = services.get(value) ?? new Set<string>();
          keys.add(keyOf(hit._id as string));
          services.set(value, keys);
        }
      }
      const buckets = [...services]
        .map(([key, keys]) => ({ key, doc_count: keys.size }))
        .sort((a, b) => b.doc_count - a.doc_count || (a.key < b.key ? -1 : 1))
        .slice(0, terms.size);
      out[name] = { buckets } as AggregationsStringTermsAggregate;
    }
  }
  return out;
}
