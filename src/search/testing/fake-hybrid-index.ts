export type FakeDoc = {
  id: string;
  service: string;
  org?: string;
  closeness: number;
  word?: number;
  topics?: string[];
  needs?: Record<string, number>;
  facets?: Record<string, string[]>;
  meters?: number;
  /** The eligibility items of a labelled service. */
  card?: string[];
  pinned?: true;
  /** How surely the service helps in a crisis, 0 to 1. */
  crisisP?: number;
};

const TEXT_CLAUSES = [
  'match',
  'multi_match',
  'match_phrase',
  'match_phrase_prefix',
  'prefix',
];

/** The lowest score that Elasticsearch gives a pinned document. */
const PINNED_SCORE = 1.7014118e38;

/** rank_features keeps 8 bits after the first. */
const storedWeight = (weight: number) => {
  const step = 2 ** (Math.floor(Math.log2(weight)) - 8);
  return Math.floor(weight / step) * step;
};

/** As after an incremental sync: the `id` field is not the `_id`. */
const idFieldOf = (doc: FakeDoc) => `field-${doc.id}`;

const sourceOf = (doc: FakeDoc) => ({
  id: idFieldOf(doc),
  name: doc.id,
  service_id: doc.service,
  organization: { id: `org-${doc.org ?? 'none'}`, name: doc.org ?? 'none' },
  sune_needs: Object.keys(doc.needs ?? {}),
  sune_need_weights: doc.needs ?? {},
  facets: doc.facets ?? {},
  elig_status: doc.card ? 'labelled' : 'open',
  elig_restrictions: doc.card ?? [],
  ...(doc.crisisP !== undefined && { crisis_p: doc.crisisP }),
  ...(doc.meters !== undefined && {
    location: { point: { lat: 47, lon: -122 } },
  }),
});

const topHitsOf = (matches: { doc: FakeDoc; score: number }[]) => ({
  top: {
    hits: {
      hits: matches.map(({ doc, score }) => ({
        _id: doc.id,
        _score: score,
        _source: sourceOf(doc),
      })),
    },
  },
});

/**
 * An in-memory index that evaluates the query clauses the hybrid search sends,
 * so a test can compare the sets of two requests instead of their text.
 */
export class FakeHybridIndex {
  readonly requests: any[] = [];
  fail: (request: any) => boolean = () => false;
  partial: (request: any) => boolean = () => false;
  failTopics = false;

  constructor(private readonly docs: FakeDoc[]) {}

  private fieldValues(doc: FakeDoc, field: string): string[] {
    if (field === 'sune_needs') return Object.keys(doc.needs ?? {});
    if (field === 'taxonomies.code') return doc.topics ?? [];
    if (field === 'organization.id') return [`org-${doc.org ?? 'none'}`];
    if (field === 'organization.name.raw') return [doc.org ?? 'none'];
    if (field === 'service.name.raw') return [doc.service];
    if (field === 'elig_status') return [doc.card ? 'labelled' : 'open'];
    if (field === 'id') return [idFieldOf(doc)];
    if (field === 'tenant_id') return ['tenant-a'];
    if (field === 'pinned') return [String(doc.pinned === true)];
    const facet = /^facets\.(.+)\.keyword$/.exec(field)?.[1];
    return facet ? (doc.facets?.[facet] ?? []) : [];
  }

  /** The score of a matching document, or undefined. */
  private score(
    doc: FakeDoc,
    query: any,
    names: Record<string, number>,
  ): number | undefined {
    const [kind, body] = Object.entries<any>(query)[0];
    const named = (value: number | undefined, name?: string) => {
      if (value !== undefined && name) names[name] = value;
      return value;
    };
    switch (kind) {
      case 'ids':
        return body.values.includes(doc.id) ? 0 : undefined;
      case 'term':
      case 'terms': {
        const [field, raw] = Object.entries<any>(body)[0];
        const wanted = [raw?.value ?? raw].flat().map(String);
        const held = this.fieldValues(doc, field);
        return wanted.some((w) => held.includes(w)) ? 0 : undefined;
      }
      case 'range': {
        const least = body.crisis_p?.gte;
        if (least === undefined) throw new Error('fake index: unknown range');
        return doc.crisisP !== undefined && doc.crisisP >= least
          ? 0
          : undefined;
      }
      case 'exists':
        return body.field !== 'location.point' || doc.meters !== undefined
          ? 0
          : undefined;
      case 'geo_shape':
      case 'geo_distance':
        return 0;
      case 'nested':
        return this.score(doc, body.query, names);
      case 'pinned':
        return body.ids.includes(doc.id)
          ? PINNED_SCORE * (1 - body.ids.indexOf(doc.id) * 1e-7)
          : this.score(doc, body.organic, names);
      case 'constant_score':
        return named(
          this.score(doc, body.filter, {}) === undefined
            ? undefined
            : (body.boost ?? 1),
          body._name,
        );
      case 'rank_feature': {
        const weight = doc.needs?.[body.field.split('.')[1]];
        return named(
          weight && storedWeight(weight) * (body.boost ?? 1),
          body._name,
        );
      }
      case 'script_score': {
        const base = this.score(doc, body.query, names);
        if (base === undefined) return undefined;
        return body.script.source.startsWith('_score')
          ? base + 0.001 * doc.closeness
          : doc.closeness;
      }
      case 'bool': {
        const must = [body.filter ?? [], body.must ?? []].flat();
        if (must.some((c: any) => this.score(doc, c, {}) === undefined)) {
          return undefined;
        }
        const mustNot = [body.must_not ?? []].flat();
        if (mustNot.some((c: any) => this.score(doc, c, {}) !== undefined)) {
          return undefined;
        }
        const should = [body.should ?? []]
          .flat()
          .map((c: any) => this.score(doc, c, names))
          .filter((s: number | undefined) => s !== undefined);
        const least =
          body.minimum_should_match ??
          (must.length === 0 && body.should?.length ? 1 : 0);
        return should.length < least
          ? undefined
          : named(
              should.reduce((a: number, b: number) => a + b, 0),
              body._name,
            );
      }
      case 'dis_max': {
        const scores = body.queries
          .map((c: any) => this.score(doc, c, names))
          .filter((s: number | undefined) => s !== undefined);
        return scores.length > 0 ? Math.max(...scores) : undefined;
      }
      case 'function_score':
        return this.score(doc, body.query, names);
      case 'match_none':
        return undefined;
      default: {
        if (!TEXT_CLAUSES.includes(kind)) {
          throw new Error(`fake index: clause ${kind} is not known`);
        }
        return doc.word;
      }
    }
  }

  private sortValue(
    { doc, score }: { doc: FakeDoc; score: number },
    clause: any,
  ): number | string | undefined {
    if (clause === '_score') return score;
    if (clause._geo_distance) return doc.meters ?? Infinity;
    if (clause['name.lc']) return doc.id;
    if (clause['organization.name.lc']) return doc.org ?? 'none';
    return undefined;
  }

  search = (request: any): Promise<any> => {
    if (request.index === 'hybrid_taxonomies') {
      if (this.failTopics) return Promise.reject(new Error('lookup failed'));
      return Promise.resolve({
        hits: { hits: [{ _score: 0.9, _source: { code: 'T-1', name: 'T' } }] },
      });
    }
    this.requests.push(request);
    if (request.docvalue_fields?.includes('elig_restrictions')) {
      return Promise.reject(new Error('elig_restrictions has no doc values'));
    }
    if (this.fail(request)) return Promise.reject(new Error('read failed'));
    const matches = this.docs.flatMap((doc, position) => {
      const names: Record<string, number> = {};
      const score = this.score(doc, request.query, names);
      return score === undefined || score < (request.min_score ?? 0)
        ? []
        : [{ doc, score, names, position }];
    });
    const clauses = [request.sort ?? '_score']
      .flat()
      .filter(
        (clause: any) =>
          matches[0] && this.sortValue(matches[0], clause) !== undefined,
      );
    matches.sort((a, b) => {
      for (const clause of clauses) {
        const x = this.sortValue(a, clause)!;
        const y = this.sortValue(b, clause)!;
        if (x !== y) return x < y === (clause === '_score') ? 1 : -1;
      }
      return a.position - b.position;
    });
    const from = request.from ?? 0;
    return Promise.resolve({
      took: 1,
      timed_out: this.partial(request),
      _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
      hits: {
        total: { value: matches.length, relation: 'eq' },
        hits: matches
          .slice(from, from + (request.size ?? 10))
          .map(({ doc, score, names }) => ({
            _index: 'hybrid',
            ...(request.stored_fields !== '_none_' && { _id: doc.id }),
            ...(request.seq_no_primary_term && { _seq_no: 1 }),
            _score: score,
            matched_queries: request.include_named_queries_score
              ? names
              : Object.keys(names),
            ...(request.sort && {
              sort: clauses.map((c: any) => this.sortValue({ doc, score }, c)),
            }),
            ...(request.docvalue_fields && {
              fields: Object.fromEntries(
                request.docvalue_fields.map((f: string) => [
                  f,
                  this.fieldValues(doc, f),
                ]),
              ),
            }),
            ...(request._source !== false && { _source: sourceOf(doc) }),
          })),
      },
      aggregations: request.aggs?.pinned
        ? {
            pinned: topHitsOf(matches.filter(({ doc }) => doc.pinned)),
            other: topHitsOf(matches.filter(({ doc }) => !doc.pinned)),
          }
        : {},
    });
  };
}
