import { buildFacetRequest } from './facet-request';

const aggs = { county: { terms: { field: 'facets.county' } } };
const filters = [{ term: { tenant_id: 't1' } }];
const build = (over: Partial<Parameters<typeof buildFacetRequest>[0]> = {}) =>
  buildFacetRequest({
    index: 'resources',
    preference: 'p1',
    filters,
    ids: undefined,
    aggs,
    ...over,
  });

describe('buildFacetRequest', () => {
  it('no facets: no request', () => {
    expect(build({ aggs: undefined })).toBeUndefined();
    expect(build({ aggs: {} })).toBeUndefined();
  });
  it('counts within the filters and reads no hits', () => {
    expect(build()).toEqual({
      index: 'resources',
      preference: 'p1',
      size: 0,
      track_total_hits: false,
      query: { bool: { filter: filters } },
      aggs,
    });
  });
  it('ids limit the counts, each id once', () => {
    expect(build({ ids: ['a', 'b', 'a'] })?.query).toEqual({
      bool: { filter: [...filters, { ids: { values: ['a', 'b'] } }] },
    });
  });
  it('an empty list counts nothing; it does not count everything', () => {
    expect(build({ ids: [] })?.query).toEqual({
      bool: { filter: [...filters, { ids: { values: [] } }] },
    });
  });
});
