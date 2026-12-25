import { SearchUtilsService } from './search-utils.service';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { HybridSearchService } from './hybrid-search.service';
import { TenantConfigService } from '../cms-config/tenant-config.service';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { createMetricsServiceMock } from 'src/metrics/testing/metrics-service.mock';
import { MetricsService } from 'src/metrics/metrics.service';

// ISS-2499: facets, filters and need counts of the v2 search. The filters of
// one request must reach every Elasticsearch request that counts anything:
// the main page request and the need-count request (with the kept ids on
// both). Facet buckets and need counts are then counts of the same set.

const headers = { 'x-tenant-id': 'tenant-a', 'accept-language': 'en' } as any;
const shards = { total: 1, successful: 1, skipped: 0, failed: 0 };
const LIST = ['b', 'a', 'c'];

const facetAggs = {
  languages: { buckets: [{ key: 'Spanish', doc_count: 7 }] },
  label_languages_en: { buckets: [{ key: 'Languages', doc_count: 7 }] },
};

const baseQuery = {
  query: 'food shelf',
  page: 1,
  limit: 3,
  filters: { languages: 'Spanish', age_group: ['a', 'b'] },
  organization_id: 'org-1',
  age: 30,
  distance: 0,
  taxonomy: [] as string[],
} as any;

const expectedClauses = [
  { term: { tenant_id: 'tenant-a' } },
  { term: { 'organization.id': 'org-1' } },
  {
    bool: {
      should: [
        { term: { 'facets.languages.keyword': 'Spanish' } },
        { term: { 'facets_en.languages.keyword': 'Spanish' } },
      ],
      minimum_should_match: 1,
    },
  },
  // Decision 1A: two values of one facet are one clause (OR inside a facet).
  {
    bool: {
      should: [
        { term: { 'facets.age_group.keyword': 'a' } },
        { term: { 'facets_en.age_group.keyword': 'a' } },
        { term: { 'facets.age_group.keyword': 'b' } },
        { term: { 'facets_en.age_group.keyword': 'b' } },
      ],
      minimum_should_match: 1,
    },
  },
];

describe('HybridSearchService facets, filters and need counts (ISS-2499)', () => {
  let service: HybridSearchService;
  let requests: any[];

  const isList = (r: any) => r._source === false && r.size === 100;
  const isCount = (r: any) => r.size === 0 && r.aggs?.need_counts;
  const isFacet = (r: any) => r.size === 0 && r.aggs?.scope_languages;
  const isMain = (r: any) => r.size === 3;

  beforeEach(async () => {
    requests = [];
    const esSearch = jest.fn((req: any) => {
      if (req.index === 'hybrid_taxonomies') {
        return Promise.resolve({ hits: { hits: [] } });
      }
      requests.push(req);
      if (isList(req)) {
        return Promise.resolve({
          hits: { hits: LIST.map((id) => ({ _id: id })) },
        });
      }
      if (isCount(req)) {
        return Promise.resolve({
          aggregations: {
            need_counts: { buckets: [{ key: 'N-FOD', doc_count: 5 }] },
          },
        });
      }
      if (isFacet(req)) {
        return Promise.resolve({
          took: 2,
          timed_out: false,
          _shards: shards,
          hits: { total: { value: 9, relation: 'eq' }, hits: [] },
          aggregations: { scope_languages: { doc_count: 9, ...facetAggs } },
        });
      }
      return Promise.resolve({
        took: 3,
        timed_out: false,
        _shards: shards,
        hits: {
          total: { value: 7, relation: 'eq' },
          hits: [
            {
              _index: 'hybrid_search_resources_en',
              _id: 'a',
              _score: 1,
              sort: [0, 1],
              fields: { matched_needs: ['N-FOD'] },
              _source: { name: 'a', facets: {}, facets_en: {} },
            },
          ],
        },
        aggregations: {},
      });
    });

    const module = await Test.createTestingModule({
      providers: [
        HybridSearchService,
        {
          provide: ElasticsearchService,
          useValue: { search: esSearch, count: jest.fn() },
        },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'EMBEDDING_BASE_URL') return 'https://embed.example';
              if (key === 'EMBEDDING_MODEL') return 'model-x';
              if (key === 'RUNPOD_API_KEY') return 'key';
              return undefined;
            }),
          },
        },
        {
          provide: TenantConfigService,
          useValue: {
            getFacets: jest
              .fn()
              .mockResolvedValue([{ facet: 'languages', name: 'Languages' }]),
            getSearchConfig: jest.fn().mockResolvedValue({}),
          },
        },
        {
          provide: RequestCacheService,
          useValue: {
            getOrSet: jest.fn((_k: any, f: any) => f()),
            getMany: jest.fn((keys: string[]) =>
              Promise.resolve(keys.map(() => undefined)),
            ),
            setMany: jest.fn().mockResolvedValue(undefined),
            deleteMany: jest.fn().mockResolvedValue(undefined),
          },
        },
        { provide: MetricsService, useValue: createMetricsServiceMock() },
      ],
    }).compile();
    service = module.get(HybridSearchService);
    jest.spyOn(service, 'embedQuery').mockResolvedValue([0.1, 0.2, 0.3, 0.4]);
  });

  const run = (extra: Record<string, unknown> = {}): Promise<any> =>
    service.searchHybrid({
      headers,
      query: baseQuery,
      rankingVersion: 'v2',
      ...extra,
    } as any);

  // The pinned page query keeps its filters under organic.
  const filtersOf = (r: any): any[] =>
    r.query.pinned ? r.query.pinned.organic.bool.filter : r.query.bool.filter;

  it('main and count requests carry the same filters and the kept ids; the main facets are returned', async () => {
    const res = await run({ countCodes: ['N-FOD', 'N-HOU'] });

    const main = requests.filter(isMain);
    const count = requests.filter(isCount);
    expect(main).toHaveLength(1);
    expect(count).toHaveLength(1);

    const mainFilters = filtersOf(main[0]);
    for (const clause of expectedClauses) {
      expect(mainFilters).toContainEqual(clause);
    }
    expect(mainFilters).toContainEqual({ ids: { values: LIST } });
    // age 30: both bounds
    expect(JSON.stringify(mainFilters)).toContain('"minimum_age"');
    expect(JSON.stringify(mainFilters)).toContain('"maximum_age"');
    expect(filtersOf(count[0])).toEqual(mainFilters);

    expect(res.search.hits.total.value).toBe(7);
    expect(res.facets).toEqual([
      {
        key: 'languages',
        name: { en: 'Languages', locale: 'Languages' },
        values: [{ en: 'Spanish', locale: 'Spanish', doc_count: 7 }],
      },
    ]);
    expect(res.needCounts).toEqual({ 'N-FOD': 5, 'N-HOU': 0 });
  });

  it('full path (needs sent): the main request carries the same filters and aggs; facets are the same', async () => {
    const res = await run({
      selectedNeeds: ['N-FOD'],
      countCodes: ['N-FOD'],
    });

    const main = requests.filter(isMain);
    expect(main).toHaveLength(1);
    const mainJson = JSON.stringify(main[0].query);
    for (const clause of expectedClauses) {
      expect(mainJson).toContain(JSON.stringify(clause));
    }
    const countFilters = filtersOf(requests.find(isCount));
    for (const clause of expectedClauses) {
      expect(countFilters).toContainEqual(clause);
    }
    expect(res.facets[0].values).toEqual([
      { en: 'Spanish', locale: 'Spanish', doc_count: 7 },
    ]);
    expect(res.search.hits.hits[0].matched_needs).toEqual(['N-FOD']);
    expect(res.needCounts).toEqual({ 'N-FOD': 5 });
  });

  it('with and without selected needs: the same facets and total for the same filters', async () => {
    const fast = await run();
    requests = [];
    const full = await run({ selectedNeeds: ['N-FOD'] });
    expect(full.facets).toEqual(fast.facets);
    expect(full.search.hits.total).toEqual(fast.search.hits.total);
  });

  it('non-v2 hybrid keeps AND: two values of one facet stay two clauses', async () => {
    await run({ rankingVersion: 'v1' });
    // The v1 hybrid request wraps its bool query in function_score.
    const filters: any[] = requests[0].query.function_score.query.bool.filter;
    const ageClauses = filters.filter((f: any) =>
      JSON.stringify(f).includes('facets.age_group.keyword'),
    );
    expect(ageClauses).toHaveLength(2);
  });

  it('no filters: no facet clause, only the tenant term', async () => {
    await run({ countCodes: ['N-FOD'] });
    requests = [];
    await service.searchHybrid({
      headers,
      query: {
        ...baseQuery,
        filters: {},
        organization_id: undefined,
        age: undefined,
      },
      rankingVersion: 'v2',
    } as any);
    expect(filtersOf(requests.find(isMain))).toEqual([
      { term: { tenant_id: 'tenant-a' } },
      { ids: { values: LIST } },
    ]);
  });

  const word = (base: string) => ({
    regexp: {
      pattern: `${base.replace(/(?<=\p{L}\p{M}*)(?=[\p{L}\u200c])/gu, '\\.?')}(['\u2019\u2018\uff07]s)?`,
    },
  });
  const inOrder = (...intervals: object[]) => ({
    all_of: { ordered: true, max_gaps: 0, intervals },
  });
  const salvationArmy = inOrder(word('Salvation'), word('Army'));

  const altName = (query: string) => ({
    match_phrase: {
      'organization.alternate_name': { query, analyzer: 'english_text' },
    },
  });
  const otherEndings = (query: string, ...smallWords: string[]) => ({
    bool: {
      must: [
        {
          match_phrase: {
            'organization.name': { query, analyzer: 'english_text' },
          },
        },
        ...smallWords.map((w) => ({
          match: { 'organization.name.clean': w },
        })),
      ],
    },
  });
  const orgNameClause = {
    bool: {
      should: [
        { intervals: { 'organization.name.clean': salvationArmy } },
        { intervals: { 'organization.alternate_name': salvationArmy } },
        altName('Salvation Army'),
        otherEndings('Salvation Army'),
      ],
      minimum_should_match: 1,
    },
  };

  it.each([
    ['Boys and Girls Club', ['Boys and Girls Club', 'Boys & Girls Club']],
    ['Food & Shelter', ['Food & Shelter', 'Food and Shelter']],
    ['AT&T Andover', ['AT&T Andover', 'AT and T Andover']],
    ['Boys&Girls', ['Boys&Girls', 'Boys and Girls']],
  ])(
    'organization_name %s: both spellings of "and", each by exact words and by other endings',
    (name, spellings) => {
      const filter = SearchUtilsService.buildOrganizationNameFilter({
        name,
        lang: 'en',
      });
      expect(filter.bool?.should).toHaveLength(spellings.length * 4);
      for (const spelling of spellings)
        expect(filter.bool?.should).toContainEqual(altName(spelling));
    },
  );

  it.each([
    ['Saint Vincent de Paul', 'St Vincent de Paul'],
    ['St. Vincent de Paul', 'Saint Vincent de Paul'],
    ['St Vincent de Paul', 'Saint Vincent de Paul'],
  ])('organization_name %s also reads %s', (name, other) => {
    expect(
      SearchUtilsService.buildOrganizationNameFilter({ name, lang: 'en' }).bool
        ?.should,
    ).toContainEqual(altName(other));
  });

  it('organization_name: initials in an alternate name leave room for the small words the analyzer drops', () => {
    expect(
      SearchUtilsService.buildOrganizationNameFilter({
        name: 'Y.W.C.A. of Lake',
        lang: 'en',
      }).bool?.should,
    ).toContainEqual({
      intervals: {
        'organization.alternate_name': {
          all_of: {
            ordered: true,
            max_gaps: 1,
            intervals: [
              {
                regexp: {
                  pattern: "Y\\.?W\\.?C\\.?A(['\u2019\u2018\uff07]s)?",
                },
              },
              {
                regexp: {
                  pattern: "L\\.?a\\.?k\\.?e(['\u2019\u2018\uff07]s)?",
                },
              },
            ],
          },
        },
      },
    });
  });

  it.each([
    ['Plan A', ['a']],
    ['In Home Care', ['in']],
    ['Volunteers of America', ['of']],
  ])(
    'organization_name %s: other endings still require the small words the analyzer drops',
    (name, smallWords) => {
      expect(
        SearchUtilsService.buildOrganizationNameFilter({ name, lang: 'en' })
          .bool?.should,
      ).toContainEqual(otherEndings(name, ...smallWords));
    },
  );

  it.each([
    ['Army, &', [word('Army')]],
    [
      "Big-Brothers U.S. O'Brien",
      [
        word('Big'),
        word('Brothers'),
        word('US'),
        word("O['\u2019\u2018\uff07]Brien"),
      ],
    ],
    ['Women\u2018s', [word('Women')]],
    ['mi\u200cshe', [word('mi\u200cshe')]],
    ['YWCA', [word('YWCA')]],
    ['Y.W.C.A.', [word('YWCA')]],
    ['St.Paul 1.5', [word('St\\.Paul'), word('1\\.5')]],
    [
      '\u6551\u4e16\u8ecd',
      [{ match: { query: '\u6551\u4e16\u8ecd', max_gaps: 0, ordered: true } }],
    ],
  ])(
    'organization_name %s in another language: the words the index holds, in order',
    (name, intervals) => {
      expect(
        SearchUtilsService.buildOrganizationNameFilter({ name, lang: 'es' }),
      ).toHaveProperty(['bool', 'should', 0, 'intervals'], {
        'organization.name.clean': {
          all_of: { ordered: true, max_gaps: 0, intervals },
        },
      });
    },
  );

  it('organization_name: punctuation alone matches nothing without an English analyzer', () => {
    expect(
      SearchUtilsService.buildOrganizationNameFilter({ name: '&', lang: 'es' }),
    ).toEqual({ match_none: {} });
  });

  it.each([
    ['plain', {}],
    ['needs sent', { selectedNeeds: ['N-FOD'] }],
    ['crisis pins', { crisisPins: { count: 2, pool: {} } }],
  ])(
    'organization_name (%s): every counting request carries it beside organization_id, without a leading The',
    async (_case, extra) => {
      await run({
        query: { ...baseQuery, organization_name: ' The Salvation Army ' },
        countCodes: ['N-FOD'],
        ...extra,
      });
      const scoped = requests
        .map((request) => JSON.stringify(request))
        .filter(
          (json) =>
            !json.includes('"aggs":{"df"') &&
            !json.includes('"query":{"bool":{"filter":[{"ids"'),
        );
      expect(scoped.length).toBeGreaterThan(1);
      for (const json of scoped) {
        expect(json).toContain(JSON.stringify(orgNameClause));
        expect(json).toContain('{"term":{"organization.id":"org-1"}}');
      }
    },
  );

  it('organization_name: another language matches the alternate name by the same word forms', async () => {
    await service.searchHybrid({
      headers: { ...headers, 'accept-language': 'es' },
      query: { ...baseQuery, organization_name: 'Salvation Army' },
      rankingVersion: 'v2',
    } as any);
    const sent = JSON.stringify(requests);
    expect(sent).toContain(
      JSON.stringify({
        intervals: { 'organization.alternate_name': salvationArmy },
      }),
    );
    expect(sent).not.toContain('english_text');
  });

  it('organization_name: the pins request carries it', async () => {
    const { request } = await service.buildPinsRequest({
      headers,
      query: { ...baseQuery, organization_name: 'Salvation Army' },
      rankingVersion: 'v2',
    } as any);
    expect(JSON.stringify(request)).toContain(JSON.stringify(orgNameClause));
  });

  it('organization_name is not a v1 parameter: a v1 request ignores it', async () => {
    await run({
      rankingVersion: 'v1',
      query: { ...baseQuery, organization_name: 'Salvation Army' },
    });
    expect(JSON.stringify(requests)).not.toContain('Salvation Army');
  });
});
