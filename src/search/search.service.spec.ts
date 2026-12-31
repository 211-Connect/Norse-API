import { RegionReachService, RegionService } from 'src/region/internal';
import { Test, TestingModule } from '@nestjs/testing';
import { createMetricsServiceMock } from 'src/metrics/testing/metrics-service.mock';
import { SearchService } from './search.service';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { TenantConfigService } from '../cms-config/tenant-config.service';
import { OrchestrationConfigService } from '../cms-config/orchestration-config.service';
import { HybridSearchService } from './hybrid-search.service';
import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SearchResourcesQueryDto } from './dto/search-query.dto';
import { MetricsService } from 'src/metrics/metrics.service';

describe('SearchService', () => {
  let service: SearchService;
  let elasticsearchService: { search: jest.Mock };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SearchService,
        {
          provide: ElasticsearchService,
          useValue: {
            search: jest.fn(),
          },
        },
        {
          provide: TenantConfigService,
          useValue: {
            getFacets: jest.fn().mockResolvedValue([]),
            getSearchConfig: jest.fn().mockResolvedValue({}),
          },
        },
        {
          provide: OrchestrationConfigService,
          useValue: {
            getCustomAttributesByTenantId: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: HybridSearchService,
          useValue: {
            searchHybrid: jest.fn(),
            buildPinsRequest: jest.fn(),
          },
        },
        {
          provide: MetricsService,
          useValue: createMetricsServiceMock(),
        },
        {
          // Area searches (`region`) are covered in search.service.area.spec.ts.
          provide: RegionService,
          useValue: { getSummaries: jest.fn(async () => []) },
        },
        {
          provide: RegionReachService,
          useValue: {
            reach: jest.fn(async () => null),
            core: jest.fn(async () => null),
          },
        },
      ],
    }).compile();

    service = module.get<SearchService>(SearchService);
    elasticsearchService = module.get(ElasticsearchService);

    elasticsearchService.search.mockResolvedValue({
      aggregations: {},
      hits: { hits: [], total: { value: 0, relation: 'eq' } },
      _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
      timed_out: false,
      took: 1,
    });
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('uses provided limit when calculating pagination offset', async () => {
    const query: SearchResourcesQueryDto = {
      query: 'housing',
      query_type: 'text',
      page: 3,
      limit: 100,
      filters: {},
      taxonomy: [],
      distance: 0,
      sort: 'relevance',
    };

    await service.searchResources({
      headers: { 'x-tenant-id': 'tenant-1', 'accept-language': 'en' } as any,
      query,
    });

    const request = elasticsearchService.search.mock.calls[0][0];
    expect(request.from).toBe(200);
    expect(request.size).toBe(100);
  });

  const housingSearch = {
    headers: { 'x-tenant-id': 'tenant-1', 'accept-language': 'en' } as any,
    query: {
      query: 'housing',
      query_type: 'text',
      page: 1,
      limit: 25,
      filters: {},
      taxonomy: [],
      distance: 0,
      sort: 'relevance',
    } as SearchResourcesQueryDto,
  };

  it('leaves taxonomy curated references out of the hits, but keeps descriptions', async () => {
    await service.searchResources(housingSearch);

    const request = elasticsearchService.search.mock.calls[0][0];
    expect(request._source_excludes).toEqual(
      expect.arrayContaining([
        'service_area',
        'taxonomies.use_references',
        'taxonomies.see_also_references',
      ]),
    );
    expect(request._source_excludes).not.toContain('taxonomies.description');
  });

  it('excludes every crisis_* and elig_* label field from the v1 request', async () => {
    await service.searchResources(housingSearch);

    const request = elasticsearchService.search.mock.calls[0][0];
    expect(request._source_excludes).toEqual(
      expect.arrayContaining(['crisis_*', 'elig_*']),
    );
  });

  it('removes elig_* and crisis_* fields from each v1 hit in the response', async () => {
    elasticsearchService.search.mockResolvedValueOnce({
      took: 1,
      timed_out: false,
      _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
      hits: {
        total: { value: 1, relation: 'eq' },
        hits: [
          {
            _id: '1',
            _source: {
              name: 'Shelter',
              elig_status: 'eligible',
              crisis_p: 0.9,
            },
          },
        ],
      },
    } as any);

    const result = await service.searchResources(housingSearch);

    const source = result.search.hits.hits[0]._source as unknown as Record<
      string,
      unknown
    >;
    expect(source.name).toBe('Shelter');
    expect(source).not.toHaveProperty('elig_status');
    expect(source).not.toHaveProperty('crisis_p');
  });

  it('accepts complex taxonomy query objects', async () => {
    const query: SearchResourcesQueryDto = {
      query: {
        OR: ['food', { AND: ['shelter', 'transportation'] }],
      },
      query_type: 'taxonomy',
      page: 1,
      limit: 25,
      filters: {},
      taxonomy: [],
      distance: 0,
      sort: 'relevance',
    };

    await expect(
      service.searchResources({
        headers: { 'x-tenant-id': 'tenant-1', 'accept-language': 'en' } as any,
        query,
      }),
    ).resolves.toBeDefined();
  });

  it('rejects complex query objects for non-taxonomy query_type', async () => {
    const query: SearchResourcesQueryDto = {
      query: { OR: ['housing'] },
      query_type: 'text',
      page: 1,
      limit: 25,
      filters: {},
      taxonomy: [],
      distance: 0,
      sort: 'relevance',
    };

    await expect(
      service.searchResources({
        headers: { 'x-tenant-id': 'tenant-1', 'accept-language': 'en' } as any,
        query,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  describe('searchPins', () => {
    it('sends the list query as a first-page projection without facets', async () => {
      await service.searchPins({
        headers: { 'x-tenant-id': 'tenant-a', 'accept-language': 'en' } as any,
        query: {
          query: 'food',
          query_type: 'text',
          page: 7,
          limit: 25,
          filters: {},
        } as any,
      });

      const request = (elasticsearchService.search as jest.Mock).mock
        .calls[0][0];

      expect(request.from).toBe(0);
      expect(request.size).toBe(10000);
      expect(request.aggs).toBeUndefined();
      expect(request._source).toContain('location.point');
    });

    const pinsQuery = {
      query: 'food',
      query_type: 'text',
      page: 1,
      limit: 25,
      filters: {},
    } as any;
    const headers = {
      'x-tenant-id': 'tenant-a',
      'accept-language': 'en',
    } as any;
    const locatedHit = {
      _index: 'resources',
      _id: 'a',
      _source: {
        service_id: 'svc-a',
        service_at_location_id: 'sal-a',
        name: 'A',
        location: { point: [-77.4, 37.5], physical_address: null },
      },
    };

    it('v1 pins: no service_id in the ES _source and the pin keys are fixed', async () => {
      (elasticsearchService.search as jest.Mock).mockResolvedValueOnce({
        hits: { total: { value: 1, relation: 'eq' }, hits: [locatedHit] },
      });
      const result = await service.searchPins({ headers, query: pinsQuery });
      const request = (elasticsearchService.search as jest.Mock).mock
        .calls[0][0];

      expect(request._source).toEqual([
        'service_at_location_id',
        'name',
        'location.point',
        'location.physical_address.address_1',
        'location.physical_address.address_2',
        'location.physical_address.city',
        'location.physical_address.state',
        'location.physical_address.postal_code',
      ]);
      expect(Object.keys(result.pins[0]).sort()).toEqual([
        'coordinates',
        'id',
        'name',
        'physical_address',
        'service_at_location_id',
      ]);
    });

    it('v2 pins: service_id is requested and returned', async () => {
      (elasticsearchService.search as jest.Mock).mockResolvedValueOnce({
        hits: { total: { value: 1, relation: 'eq' }, hits: [locatedHit] },
      });
      const result = await service.searchPins({
        headers,
        query: pinsQuery,
        rankingVersion: 'v2',
      });
      const request = (elasticsearchService.search as jest.Mock).mock
        .calls[0][0];

      expect(request._source).toContain('service_id');
      expect(result.pins[0].service_id).toBe('svc-a');
    });

    it('v2 need tab pins with a failed need list are a 503, not an empty map', async () => {
      const hybrid = (service as any).hybridSearchService;
      (hybrid.buildPinsRequest as jest.Mock).mockResolvedValueOnce({
        request: { index: 'resources' },
        needListFailed: true,
      });

      await expect(
        service.searchPins({
          headers,
          query: { ...pinsQuery, query_type: 'hybrid' },
          rankingVersion: 'v2',
          memberNeeds: [['N-FOD']],
          memberStrong: true,
        }),
      ).rejects.toThrow(ServiceUnavailableException);
      expect(elasticsearchService.search).not.toHaveBeenCalled();
    });

    it('rejects the queries GET /search rejects', async () => {
      await expect(
        service.searchPins({
          headers: { 'x-tenant-id': 'tenant-a' } as any,
          query: { query: 42, query_type: 'text' } as any,
        }),
      ).rejects.toThrow('Invalid query type');
    });
  });

  describe('organization_id filter', () => {
    const hasOrgTerm = (filterClauses: any[]) =>
      filterClauses.some(
        (clause: any) => clause.term?.['organization.id'] === 'org-123',
      );

    it('terminal org view: empty query + organization_id -> match_all scoped by organization.id', async () => {
      const query: SearchResourcesQueryDto = {
        query: '',
        query_type: 'text',
        page: 1,
        limit: 25,
        filters: {},
        organization_id: 'org-123',
        taxonomy: [],
        distance: 0,
        sort: 'relevance',
      };

      await service.searchResources({
        headers: { 'x-tenant-id': 'tenant-1', 'accept-language': 'en' } as any,
        query,
      });

      const request = elasticsearchService.search.mock.calls[0][0];
      expect(request.query.bool.must).toEqual({ match_all: {} });
      expect(hasOrgTerm(request.query.bool.filter)).toBe(true);
    });

    it('composes with a text query: keyword search scoped by organization.id', async () => {
      const query: SearchResourcesQueryDto = {
        query: 'housing',
        query_type: 'text',
        page: 1,
        limit: 25,
        filters: {},
        organization_id: 'org-123',
        taxonomy: [],
        distance: 0,
        sort: 'relevance',
      };

      await service.searchResources({
        headers: { 'x-tenant-id': 'tenant-1', 'accept-language': 'en' } as any,
        query,
      });

      const request = elasticsearchService.search.mock.calls[0][0];
      // keyword query still matches text via should clauses...
      expect(request.query.bool.should).toBeDefined();
      // ...and is scoped to the org by the shared filter builder.
      expect(hasOrgTerm(request.query.bool.filter)).toBe(true);
    });

    it('composes with geo (coords/distance) alongside the org scope', async () => {
      const query: SearchResourcesQueryDto = {
        query: '',
        query_type: 'text',
        page: 1,
        limit: 25,
        filters: {},
        organization_id: 'org-123',
        taxonomy: [],
        coords: [-120.740135, 47.751076],
        distance: 10,
        sort: 'relevance',
      };

      await service.searchResources({
        headers: { 'x-tenant-id': 'tenant-1', 'accept-language': 'en' } as any,
        query,
      });

      const filterClauses =
        elasticsearchService.search.mock.calls[0][0].query.bool.filter;
      expect(hasOrgTerm(filterClauses)).toBe(true);
      expect(filterClauses.some((clause: any) => 'geo_shape' in clause)).toBe(
        true,
      );
    });

    it('omits the organization.id term when organization_id is absent', async () => {
      const query: SearchResourcesQueryDto = {
        query: 'housing',
        query_type: 'text',
        page: 1,
        limit: 25,
        filters: {},
        taxonomy: [],
        distance: 0,
        sort: 'relevance',
      };

      await service.searchResources({
        headers: { 'x-tenant-id': 'tenant-1', 'accept-language': 'en' } as any,
        query,
      });

      const filterClauses =
        elasticsearchService.search.mock.calls[0][0].query.bool.filter;
      expect(
        filterClauses.some((clause: any) => clause.term?.['organization.id']),
      ).toBe(false);
    });
  });

  describe('pinned_resources_mode', () => {
    let tenantConfigService: { getSearchConfig: jest.Mock };

    beforeEach(() => {
      tenantConfigService = (service as any).tenantConfigService;
    });

    it('omits the priority sort tier when pinned_resources_mode is ignore', async () => {
      tenantConfigService.getSearchConfig.mockResolvedValue({
        pinned_resources_mode: 'ignore',
      });

      await service.searchResources({
        headers: { 'x-tenant-id': 'tenant-1', 'accept-language': 'en' } as any,
        query: {
          query: 'housing',
          query_type: 'text',
          page: 1,
          limit: 25,
          filters: {},
          taxonomy: [],
          distance: 0,
          sort: 'relevance',
        },
      });

      const request = elasticsearchService.search.mock.calls[0][0];
      expect(request.sort).not.toContainEqual({ priority: 'desc' });
      expect(request.sort).toEqual([
        '_score',
        { 'service_at_location_id.raw': { order: 'asc' } },
      ]);
    });

    it('keeps the priority sort tier when pinned_resources_mode is boost', async () => {
      tenantConfigService.getSearchConfig.mockResolvedValue({
        pinned_resources_mode: 'boost',
      });

      await service.searchResources({
        headers: { 'x-tenant-id': 'tenant-1', 'accept-language': 'en' } as any,
        query: {
          query: 'housing',
          query_type: 'text',
          page: 1,
          limit: 25,
          filters: {},
          taxonomy: [],
          distance: 0,
          sort: 'relevance',
        },
      });

      const request = elasticsearchService.search.mock.calls[0][0];
      expect(request.sort[0]).toEqual({ priority: 'desc' });
    });

    it('defaults to keeping the priority sort tier when pinned_resources_mode is missing', async () => {
      tenantConfigService.getSearchConfig.mockResolvedValue({});

      await service.searchResources({
        headers: { 'x-tenant-id': 'tenant-1', 'accept-language': 'en' } as any,
        query: {
          query: 'housing',
          query_type: 'text',
          page: 1,
          limit: 25,
          filters: {},
          taxonomy: [],
          distance: 0,
          sort: 'relevance',
        },
      });

      const request = elasticsearchService.search.mock.calls[0][0];
      expect(request.sort[0]).toEqual({ priority: 'desc' });
    });
  });

  // Typo tolerance has to reach the query, not just exist as a helper. With
  // `operator: AND` and no stemming on resources_*, one transposed letter
  // returned zero results out of 63,580 — see internal/text-matching.
  it('pairs every lexical clause with a de-boosted fuzzy fallback', async () => {
    await service.searchResources({
      headers: { 'x-tenant-id': 'tenant-1', 'accept-language': 'en' } as any,
      query: {
        // 'text' with a non-empty query resolves to the internal KEYWORD
        // branch (getQueryType), which is the clause 51 of 59 tenants hit.
        query: 'hosuing assistance',
        query_type: 'text',
        page: 1,
        limit: 25,
        filters: {},
        taxonomy: [],
        distance: 0,
        sort: 'relevance',
      } as SearchResourcesQueryDto,
    });

    const request = elasticsearchService.search.mock.calls[0][0];
    const clauses: string[] =
      JSON.stringify(request).match(/"multi_match":\{.*?\}/g) ?? [];
    const fuzzy = clauses.filter((c) => c.includes('"fuzziness":"AUTO"'));
    const exact = clauses.filter((c) => !c.includes('"fuzziness":"AUTO"'));

    // One fallback per exact clause — never a replacement, or queries with no
    // typo get reordered for no reason.
    expect(exact.length).toBeGreaterThan(0);
    expect(fuzzy.length).toBe(exact.length);
    for (const c of fuzzy) {
      expect(c).toContain('"prefix_length":2');
      expect(c).toContain('"boost":0.01');
    }
  });

  describe('shard-copy preference', () => {
    const headers = {
      'x-tenant-id': 'tenant-1',
      'accept-language': 'en',
    } as any;
    const baseQuery: SearchResourcesQueryDto = {
      query: 'food',
      query_type: 'text',
      page: 1,
      limit: 100,
      filters: {},
      taxonomy: [],
      distance: 0,
      sort: 'relevance',
    };

    const preferenceOf = async (query: any, h: any = headers) => {
      elasticsearchService.search.mockClear();
      await service.searchResources({ headers: h, query });
      return elasticsearchService.search.mock.calls[0][0].preference;
    };

    it('pins a text search to a preference', async () => {
      const preference = await preferenceOf(baseQuery);

      expect(preference).toEqual(expect.any(String));
      // A leading underscore is Elasticsearch's reserved preference syntax.
      expect(preference).not.toMatch(/^_/);
    });

    it('keeps the same preference for every page, limit and sort of a search', async () => {
      const preferences = [
        await preferenceOf(baseQuery),
        await preferenceOf({ ...baseQuery, page: 4, limit: 25 }),
        await preferenceOf({ ...baseQuery, sort: 'name' }),
      ];

      expect(preferences[0]).toEqual(expect.any(String));
      expect(new Set(preferences).size).toBe(1);
    });

    it('uses a different preference for a different search', async () => {
      const base = await preferenceOf(baseQuery);
      const otherText = await preferenceOf({ ...baseQuery, query: 'rent' });
      const otherTenant = await preferenceOf(baseQuery, {
        ...headers,
        'x-tenant-id': 'tenant-b',
      });
      const otherFilter = await preferenceOf({
        ...baseQuery,
        organization_id: 'org-1',
      });
      const otherType = await preferenceOf({
        ...baseQuery,
        query: 'BD-1800',
        query_type: 'taxonomy',
      });
      const sameTextAsTaxonomy = await preferenceOf({
        ...baseQuery,
        query: 'BD-1800',
      });

      expect(
        new Set([
          base,
          otherText,
          otherTenant,
          otherFilter,
          otherType,
          sameTextAsTaxonomy,
        ]).size,
      ).toBe(6);
    });
  });
});
