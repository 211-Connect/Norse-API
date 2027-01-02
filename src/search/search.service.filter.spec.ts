import { RegionReachService, RegionService } from 'src/region/internal';
import { Test, TestingModule } from '@nestjs/testing';
import { createMetricsServiceMock } from 'src/metrics/testing/metrics-service.mock';
import { SearchService } from './search.service';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { SearchResourcesQueryDto } from './dto/search-query.dto';
import { BadRequestException } from '@nestjs/common';
import { SearchResourcesBodyDto } from './dto/search-body.dto';
import { TenantConfigService } from '../cms-config/tenant-config.service';
import { OrchestrationConfigService } from '../cms-config/orchestration-config.service';
import { HybridSearchV1Service } from './hybrid-search-v1.service';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { MetricsService } from 'src/metrics/metrics.service';

describe('SearchService Logic', () => {
  let service: SearchService;

  const mockEsService = {
    search: jest.fn().mockResolvedValue({
      aggregations: {},
      hits: { hits: [], total: { value: 0 } },
      _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
      timed_out: false,
      took: 1,
    }),
  };

  const mockTenantConfigService = {
    getFacets: jest.fn().mockResolvedValue([]),
    getSearchConfig: jest.fn().mockResolvedValue({}),
  };

  const mockOrchestrationConfigService = {
    getCustomAttributesByTenantId: jest.fn().mockResolvedValue([]),
  };

  const mockHybridSearchService = {
    search: jest.fn().mockResolvedValue({
      hits: { hits: [], total: { value: 0 } },
      aggregations: {},
      facets: {},
      facet_labels: {},
    }),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SearchService,
        {
          provide: ElasticsearchService,
          useValue: mockEsService,
        },
        {
          provide: TenantConfigService,
          useValue: mockTenantConfigService,
        },
        {
          provide: OrchestrationConfigService,
          useValue: mockOrchestrationConfigService,
        },
        {
          provide: HybridSearchV1Service,
          useValue: mockHybridSearchService,
        },
        {
          provide: RequestCacheService,
          useValue: {
            getOrSet: jest.fn((_key, factory) => factory()),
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

    jest.clearAllMocks();
  });

  const getFiltersFromLastCall = () => {
    const callArgs = mockEsService.search.mock.calls[0][0];
    return callArgs.query.bool.filter;
  };

  const baseQuery: SearchResourcesQueryDto = {
    query: '',
    page: 1,
    limit: 25,
    filters: {},
    taxonomy: [],
    distance: 0,
    query_type: 'text',
    sort: 'relevance',
  };

  // ISS-2755: proximity mode must require a result with no map point to have a
  // service area containing the search point, on every keyword search path.
  // The branch is found anywhere in the request, so the test doesn't depend on
  // how each query type nests its filters.
  describe('proximity rule for results with no map point (ISS-2755)', () => {
    const COORDS = [-74.89, 44.93];

    const findLackingCoordinatesBranch = (node: unknown): any => {
      if (node === null || typeof node !== 'object') return undefined;
      const bool = (node as any).bool;
      if (bool?.must_not?.exists?.field === 'location.point') return node;
      for (const child of Object.values(node as object)) {
        const found = findLackingCoordinatesBranch(child);
        if (found) return found;
      }
      return undefined;
    };

    const expectServiceAreaRequired = (request: unknown) => {
      expect(findLackingCoordinatesBranch(request)).toEqual({
        bool: {
          must_not: { exists: { field: 'location.point' } },
          filter: {
            geo_shape: {
              service_area: {
                shape: { type: 'point', coordinates: COORDS },
                relation: 'contains',
              },
            },
          },
        },
      });
    };

    const proximity = (overrides: Partial<SearchResourcesQueryDto>) =>
      ({
        ...baseQuery,
        coords: COORDS,
        distance: 25,
        geo_type: 'proximity',
        ...overrides,
      }) as SearchResourcesQueryDto;

    it.each<[string, Partial<SearchResourcesQueryDto>]>([
      ['text (keyword)', { query: 'counseling', query_type: 'text' }],
      ['text, empty (match_all)', { query: '', query_type: 'text' }],
      ['taxonomy', { query: 'BM-1400', query_type: 'taxonomy' }],
      [
        'taxonomy, complex query',
        {
          query: { OR: ['BM-1400', { AND: ['BH-1800', 'BV-8900'] }] } as any,
          query_type: 'taxonomy',
        },
      ],
      ['more_like_this', { query: 'counseling', query_type: 'more_like_this' }],
    ])('GET/POST /search, query_type %s', async (_label, overrides) => {
      await service.searchResources({
        headers: { 'x-tenant-id': 'test-tenant' } as any,
        query: proximity(overrides),
      });

      expectServiceAreaRequired(mockEsService.search.mock.calls[0][0]);
    });

    it('GET /search/pins', async () => {
      await service.searchPins({
        headers: { 'x-tenant-id': 'test-tenant' } as any,
        query: proximity({ query: 'counseling', query_type: 'text' }),
      });

      expectServiceAreaRequired(mockEsService.search.mock.calls[0][0]);
    });
  });

  it('should apply boundary search filter', async () => {
    const query: SearchResourcesQueryDto = {
      ...baseQuery,
      geo_type: 'boundary',
    };
    const geometry: any = {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
          [0, 0],
        ],
      ],
    };
    const body: SearchResourcesBodyDto = { geometry };

    await service.searchResources({
      headers: { 'x-tenant-id': 'test-tenant' } as any,
      query,
      body,
    });

    const filters = getFiltersFromLastCall();
    const geoShapeFilter = filters.find(
      (f) => f.geo_shape && f.geo_shape.service_area,
    );
    expect(geoShapeFilter).toBeDefined();
    expect(geoShapeFilter.geo_shape.service_area.relation).toBe('intersects');
    expect(geoShapeFilter.geo_shape.service_area.shape).toEqual(geometry);
  });

  it('should throw BadRequestException if boundary search missing geometry', async () => {
    const query: SearchResourcesQueryDto = {
      ...baseQuery,
      geo_type: 'boundary',
    };

    await expect(
      service.searchResources({
        headers: { 'x-tenant-id': 'test-tenant' } as any,
        query,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('should apply double filtering for proximity search (coords + distance > 0)', async () => {
    const query: SearchResourcesQueryDto = {
      ...baseQuery,
      coords: [-93.2, 44.9],
      distance: 10,
    };

    await service.searchResources({
      headers: { 'x-tenant-id': 'test-tenant' } as any,
      query,
    });

    const filters = getFiltersFromLastCall();

    // Filter 1: Service Area Contains
    const svcAreaFilter = filters.find(
      (f) => f.geo_shape && f.geo_shape.service_area,
    );
    expect(svcAreaFilter).toBeDefined();
    expect(svcAreaFilter.geo_shape.service_area.relation).toBe('contains');
    expect(svcAreaFilter.geo_shape.service_area.shape.coordinates).toEqual([
      -93.2, 44.9,
    ]);

    // Filter 2: Geo Distance
    // Implementation wraps it in bool -> should -> bool -> must -> geo_distance
    // Or just look for any filter that has bool logic
    // In code: filters.push({ bool: { should: [ ... ] } })
    const boolFilter = filters.find((f) => f.bool && f.bool.should);
    expect(boolFilter).toBeDefined();

    // Dig deeper to find geo_distance
    const shouldClauses = boolFilter.bool.should;
    const mustDate = shouldClauses.find((c) => c.bool && c.bool.must);
    const geoDist = mustDate.bool.must.find((m) => m.geo_distance);

    expect(geoDist).toBeDefined();
    expect(geoDist.geo_distance.distance).toBe('10miles');
    expect(geoDist.geo_distance['location.point']).toEqual({
      lon: -93.2,
      lat: 44.9,
    });
  });

  it('should apply ONLY service area filter for proximity search (distance = 0)', async () => {
    const query: SearchResourcesQueryDto = {
      ...baseQuery,
      coords: [-93.2, 44.9],
      distance: 0,
    };

    await service.searchResources({
      headers: { 'x-tenant-id': 'test-tenant' } as any,
      query,
    });

    const filters = getFiltersFromLastCall();

    const svcAreaFilter = filters.find(
      (f) => f.geo_shape && f.geo_shape.service_area,
    );
    expect(svcAreaFilter).toBeDefined();

    // Should NOT have geo_distance filter
    const boolFilter = filters.find((f) => f.bool && f.bool.should); // This was the complex double filter structure
    expect(boolFilter).toBeUndefined();
  });

  it('should apply ONLY service area filter for proximity search (no distance provided)', async () => {
    // DTO default is 0, so strict check if undefined behaves like 0 is covered by DTO logic.
    // But let's testing passing explicitly undefined distance if possible, or just rely on default.
    // The DTO ensures distance is 0 if missing.
    const query: SearchResourcesQueryDto = {
      ...baseQuery,
      coords: [-93.2, 44.9],
    };

    await service.searchResources({
      headers: { 'x-tenant-id': 'test-tenant' } as any,
      query,
    });

    const filters = getFiltersFromLastCall();
    const svcAreaFilter = filters.find(
      (f) => f.geo_shape && f.geo_shape.service_area,
    );
    expect(svcAreaFilter).toBeDefined();
    const boolFilter = filters.find((f) => f.bool && f.bool.should);
    expect(boolFilter).toBeUndefined();
  });

  it('should apply NO geo filters if no coords provided', async () => {
    const query: SearchResourcesQueryDto = {
      ...baseQuery,
      distance: 10,
    }; // Distance ignored without coords

    await service.searchResources({
      headers: { 'x-tenant-id': 'test-tenant' } as any,
      query,
    });

    const filters = getFiltersFromLastCall();
    const svcAreaFilter = filters.find((f) => f.geo_shape);
    const boolFilter = filters.find((f) => f.bool && f.bool.should);

    expect(svcAreaFilter).toBeUndefined();
    expect(boolFilter).toBeUndefined();
  });

  it('should apply age filter with open interval logic', async () => {
    const query: SearchResourcesQueryDto = { ...baseQuery, age: 12 };

    await service.searchResources({
      headers: { 'x-tenant-id': 'test-tenant' } as any,
      query,
    });

    const filters = getFiltersFromLastCall();
    const ageFilter = filters.find((f) =>
      f.bool?.must?.some((clause) =>
        clause.bool?.should?.some((inner) => inner.range?.['minimum_age']),
      ),
    );

    expect(ageFilter).toBeDefined();

    const mustClauses = ageFilter.bool.must;
    const minClause = mustClauses[0].bool;
    const maxClause = mustClauses[1].bool;

    expect(minClause.minimum_should_match).toBe(1);
    expect(maxClause.minimum_should_match).toBe(1);

    const minRange = minClause.should.find((s) => s.range?.['minimum_age']);
    const maxRange = maxClause.should.find((s) => s.range?.['maximum_age']);

    expect(minRange.range['minimum_age'].lte).toBe(12);
    expect(maxRange.range['maximum_age'].gte).toBe(12);
  });

  it('should not apply age filter when age is not provided', async () => {
    await service.searchResources({
      headers: { 'x-tenant-id': 'test-tenant' } as any,
      query: baseQuery,
    });

    const filters = getFiltersFromLastCall();
    const hasAgeFilter = filters.some((f) =>
      f.bool?.must?.some((clause) => {
        const shouldClauses = clause.bool?.should;
        if (!shouldClauses) {
          return false;
        }

        return shouldClauses.some(
          (inner) =>
            inner.range?.['service.minimum_age'] ||
            inner.range?.['service.maximum_age'],
        );
      }),
    );

    expect(hasAgeFilter).toBe(false);
  });

  it('should apply ONLY geo_distance filter for geo_type=proximity (distance > 0)', async () => {
    const query: SearchResourcesQueryDto = {
      ...baseQuery,
      coords: [-93.2, 44.9],
      distance: 10,
      geo_type: 'proximity',
    };

    await service.searchResources({
      headers: { 'x-tenant-id': 'test-tenant' } as any,
      query,
    });

    const filters = getFiltersFromLastCall();

    const svcAreaFilter = filters.find(
      (f) => f.geo_shape && f.geo_shape.service_area,
    );
    expect(svcAreaFilter).toBeUndefined();

    const boolFilter = filters.find((f) => f.bool && f.bool.should);
    expect(boolFilter).toBeDefined();

    const shouldClauses = boolFilter.bool.should;
    const mustClause = shouldClauses.find((c) => c.bool && c.bool.must);
    const geoDist = mustClause.bool.must.find((m) => m.geo_distance);

    expect(geoDist).toBeDefined();
    expect(geoDist.geo_distance.distance).toBe('10miles');
  });

  it('should apply NO geo filters for geo_type=proximity with no distance', async () => {
    const query: SearchResourcesQueryDto = {
      ...baseQuery,
      coords: [-93.2, 44.9],
      distance: 0,
      geo_type: 'proximity',
    };

    await service.searchResources({
      headers: { 'x-tenant-id': 'test-tenant' } as any,
      query,
    });

    const filters = getFiltersFromLastCall();
    const svcAreaFilter = filters.find((f) => f.geo_shape);
    const boolFilter = filters.find((f) => f.bool && f.bool.should);

    expect(svcAreaFilter).toBeUndefined();
    expect(boolFilter).toBeUndefined();
  });

  it('should sort taxonomy search by distance when coords are provided and sort is unset (relevance default)', async () => {
    const query: SearchResourcesQueryDto = {
      ...baseQuery,
      query_type: 'taxonomy',
      query: 'BM-1400',
      coords: [-93.2, 44.9],
      distance: 10,
    };

    await service.searchResources({
      headers: { 'x-tenant-id': 'test-tenant' } as any,
      query,
    });

    const callArgs = mockEsService.search.mock.calls[0][0];
    const geoDistanceSort = callArgs.sort.find((s) => s._geo_distance);

    expect(geoDistanceSort).toBeDefined();
    expect(geoDistanceSort._geo_distance['location.point']).toEqual({
      lon: -93.2,
      lat: 44.9,
    });
  });

  it('should fall back to service_at_location_id sort for taxonomy search with no coords', async () => {
    const query: SearchResourcesQueryDto = {
      ...baseQuery,
      query_type: 'taxonomy',
      query: 'BM-1400',
    };

    await service.searchResources({
      headers: { 'x-tenant-id': 'test-tenant' } as any,
      query,
    });

    const callArgs = mockEsService.search.mock.calls[0][0];
    const geoDistanceSort = callArgs.sort.find((s) => s._geo_distance);
    const idSort = callArgs.sort.find((s) => s['service_at_location_id.raw']);

    expect(geoDistanceSort).toBeUndefined();
    expect(idSort).toBeDefined();
  });

  it('should not silently fall through to a name sort for sort=distance with no coords (ISS-1367)', async () => {
    const query: SearchResourcesQueryDto = {
      ...baseQuery,
      query: 'food pantry',
      sort: 'distance',
    };

    await service.searchResources({
      headers: { 'x-tenant-id': 'test-tenant' } as any,
      query,
    });

    const callArgs = mockEsService.search.mock.calls[0][0];
    const geoDistanceSort = callArgs.sort.find((s) => s._geo_distance);
    const nameSort = callArgs.sort.find((s) => s['name.raw']);

    expect(geoDistanceSort).toBeUndefined();
    expect(nameSort).toBeUndefined();
    expect(callArgs.sort).toEqual([
      { priority: 'desc' },
      '_score',
      { 'service_at_location_id.raw': { order: 'asc' } },
    ]);
  });
});
