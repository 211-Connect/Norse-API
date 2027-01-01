import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { HybridSearchService } from './hybrid-search.service';
import { v1Of } from './testing/v1-of';
import { SearchUtilsService } from './search-utils.service';
import { TenantConfigService } from '../cms-config/tenant-config.service';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { createMetricsServiceMock } from 'src/metrics/testing/metrics-service.mock';
import { MetricsService } from 'src/metrics/metrics.service';

const headers = {
  'x-tenant-id': 'tenant-a',
  'accept-language': 'en',
} as any;

const tenantFacets = [
  { facet: 'languages', name: 'Languages' },
  { facet: 'payment_options', name: 'Payment Options' },
];

const terms = (...keys: Array<[string, number]>) => ({
  buckets: keys.map(([key, doc_count]) => ({ key, doc_count })),
});

const mainResponse = {
  took: 5,
  timed_out: false,
  _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
  hits: {
    total: { value: 33, relation: 'eq' },
    hits: [
      {
        _index: 'hybrid_search_resources_en',
        _id: 'doc-1',
        _score: 1,
        _source: { name: 'Shelter', facets: {}, facets_en: {} },
      },
    ],
  },
  aggregations: {
    languages: terms(['Spanish', 33], ['Interpreter services', 5]),
    payment_options: terms(['Free', 20]),
  },
};

const facetResponse = {
  took: 3,
  timed_out: false,
  _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
  hits: { total: { value: 1000, relation: 'eq' }, hits: [] },
  aggregations: {
    scope_languages: {
      doc_count: 60,
      languages: terms(['Spanish', 33], ['Interpreter services', 18]),
    },
    scope_payment_options: {
      doc_count: 33,
      payment_options: terms(['Free', 20], ['Low cost', 4]),
    },
  },
};

const valuesOf = (facets: any[], key: string) =>
  Object.fromEntries(
    facets
      .find((f) => f.key === key)
      .values.map((v: any) => [v.en, v.doc_count]),
  );

const clauseValues = (clause: any): string[] =>
  JSON.stringify(clause).match(/"term":\{"[^"]+":"([^"]+)"\}/g) ?? [];

describe('HybridSearchService, disjunctive facet counts', () => {
  let service: HybridSearchService;
  let requests: any[];

  const isFacetRequest = (r: any) =>
    r.size === 0 &&
    Object.keys(r.aggs ?? {}).some((k) => k.startsWith('scope_'));

  beforeEach(async () => {
    requests = [];
    const esSearch = jest.fn((req: any) => {
      requests.push(req);
      if (req.index === 'hybrid_taxonomies') {
        return Promise.resolve({ hits: { hits: [] } });
      }
      if (isFacetRequest(req)) return Promise.resolve(facetResponse);
      return Promise.resolve(mainResponse);
    });
    const module = await Test.createTestingModule({
      providers: [
        HybridSearchService,
        {
          provide: ElasticsearchService,
          useValue: {
            search: esSearch,
            count: jest.fn(),
            indices: { existsAlias: jest.fn().mockResolvedValue(false) },
          },
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn(() => undefined) },
        },
        {
          provide: TenantConfigService,
          useValue: {
            getFacets: jest.fn().mockResolvedValue(tenantFacets),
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

  const run = (
    filters: Record<string, string | string[]>,
    searchOf = (options: any): Promise<any> => service.searchHybrid(options),
  ) =>
    searchOf({
      headers,
      query: {
        query: '',
        page: 1,
        limit: 25,
        filters,
        distance: 0,
        taxonomy: [] as string[],
      } as any,
    } as any);

  const mainOf = () => requests.find((r) => r.size === 25);
  const facetRequestOf = () => requests.find(isFacetRequest);

  it('counts a facet without its own filter and the others with it', async () => {
    const res = await run({ languages: ['Spanish'] });

    const facetRequest = facetRequestOf();
    expect(facetRequest).toBeDefined();
    expect(JSON.stringify(facetRequest.query)).not.toContain('Spanish');
    expect(
      JSON.stringify(facetRequest.aggs.scope_languages.filter),
    ).not.toContain('Spanish');
    expect(
      JSON.stringify(facetRequest.aggs.scope_payment_options.filter),
    ).toContain('Spanish');
    expect(valuesOf(res.facets, 'languages')).toEqual({
      Spanish: 33,
      'Interpreter services': 18,
    });
    expect(valuesOf(res.facets, 'payment_options')).toEqual({
      Free: 20,
      'Low cost': 4,
    });
  });

  it('keeps the hits and the total filtered by every facet', async () => {
    await run({ languages: ['Spanish'] });

    expect(JSON.stringify(mainOf().query)).toContain('Spanish');
    expect(mainOf().aggs).toBeUndefined();
  });

  it('leaves each facet its other facets filters when two are picked', async () => {
    await run({ languages: ['Spanish'], payment_options: ['Free'] });

    const { aggs } = facetRequestOf();
    expect(clauseValues(aggs.scope_languages.filter)).toEqual(
      clauseValues(
        SearchUtilsService.buildFacetFilters(
          { payment_options: ['Free'] },
          'or-within-facet',
        ),
      ),
    );
    expect(clauseValues(aggs.scope_payment_options.filter)).toEqual(
      clauseValues(
        SearchUtilsService.buildFacetFilters(
          { languages: ['Spanish'] },
          'or-within-facet',
        ),
      ),
    );
  });

  it('sends no facet request without a facet filter', async () => {
    await run({});

    expect(facetRequestOf()).toBeUndefined();
    expect(mainOf().aggs).toBeDefined();
  });

  it('leaves v1 with its own request', async () => {
    await run({ languages: ['Spanish'] }, (options) =>
      v1Of(service).search(options),
    );

    expect(facetRequestOf()).toBeUndefined();
    expect(mainOf().aggs).toBeDefined();
  });
  it('routes the search to the same shards with and without a facet filter', async () => {
    await run({});
    const withoutFilter = new Set(requests.map((r) => r.preference));
    requests.length = 0;
    await run({ languages: ['Spanish'] });
    const withFilter = new Set(requests.map((r) => r.preference));

    expect(withoutFilter.size).toBe(1);
    expect(withFilter).toEqual(withoutFilter);
  });
});
