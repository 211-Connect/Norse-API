import { countTermsPerService, serviceFacetsRead } from './service-facets';

const terms = (field: string, size = 100) => ({ terms: { field, size } });

describe('service facets', () => {
  const values = {
    languages: { languages: terms('facets.languages.keyword') },
    cost: { cost: terms('facets.cost.keyword') },
  };
  const hit = (
    id: string,
    fields: Record<string, string[]>,
    matched: string[] = [],
  ) => ({ _id: id, fields, matched_queries: matched });
  const keyOf = (id: string) => id[0];

  it('counts a service once, however many of its locations hold the value', () => {
    const counted = countTermsPerService({
      values,
      hits: [
        hit('a1', { 'facets.languages.keyword': ['Spanish', 'Thai'] }),
        hit('a2', { 'facets.languages.keyword': ['Spanish'] }),
        hit('b1', { 'facets.languages.keyword': ['Spanish'] }),
      ],
      keyOf,
      filteredFacets: [],
    });
    expect(counted.languages.buckets).toEqual([
      { key: 'Spanish', doc_count: 2 },
      { key: 'Thai', doc_count: 1 },
    ]);
    expect(counted.cost.buckets).toEqual([]);
  });

  it('counts a facet without its own filter and with the filters of the others', () => {
    const counted = countTermsPerService({
      values,
      hits: [
        hit(
          'a1',
          {
            'facets.languages.keyword': ['Spanish'],
            'facets.cost.keyword': ['Free'],
          },
          ['languages'],
        ),
        hit(
          'b1',
          {
            'facets.languages.keyword': ['Thai'],
            'facets.cost.keyword': ['Free'],
          },
          [],
        ),
      ],
      keyOf,
      filteredFacets: ['languages'],
    });
    expect(counted.languages.buckets).toHaveLength(2);
    expect(counted.cost.buckets).toEqual([{ key: 'Free', doc_count: 1 }]);
  });

  it('reads the values and names each facet filter', () => {
    const read = serviceFacetsRead({
      values,
      labels: { label_languages_en: terms('x', 1) },
      groups: { languages: [{ term: { a: 'b' } }], cost: [] },
      ids: ['a1', 'a2'],
    }) as any;
    expect(read.size).toBe(2);
    expect(read.docvalue_fields).toEqual([
      'facets.languages.keyword',
      'facets.cost.keyword',
    ]);
    expect(read.query.bool.should.map((c: any) => c.bool._name)).toEqual([
      'languages',
    ]);
    expect(read.aggs).toEqual({ label_languages_en: terms('x', 1) });
  });
});
