import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { createMetricsServiceMock } from 'src/metrics/testing/metrics-service.mock';
import { MetricsService } from 'src/metrics/metrics.service';
import { RegionReachService, RegionService } from 'src/region/internal';
import { TenantConfigService } from '../cms-config/tenant-config.service';
import { OrchestrationConfigService } from '../cms-config/orchestration-config.service';
import { SearchService } from './search.service';
import { HybridSearchService } from './hybrid-search.service';
import { SearchResourcesQueryDto } from './dto/search-query.dto';
import { SearchUtilsService } from './search-utils.service';
import { isMarkedNotStorable } from '../common/interceptors/cdn-cache-control.interceptor';
import { runTrackingDegraded } from '../common/degraded/degraded-scope';

const KING = {
  id: 'county:53033',
  type: 'county',
  name: 'King County, WA',
  state: 'WA',
};

const query = (
  overrides: Partial<SearchResourcesQueryDto> = {},
): SearchResourcesQueryDto => ({
  query: '',
  query_type: 'text',
  page: 1,
  limit: 25,
  filters: {},
  taxonomy: [],
  distance: 0,
  sort: 'relevance',
  ...overrides,
});
const headers = { 'x-tenant-id': 'tenant-1', 'accept-language': 'en' } as any;

describe('SearchService area search (region)', () => {
  let service: SearchService;
  const search = jest.fn();
  const getSearchConfig = jest.fn();
  const getSummaries = jest.fn();
  const searchHybrid = jest.fn();
  const buildPinsRequest = jest.fn();
  const grown = { type: 'Polygon', coordinates: [[[0, 0]]] };
  const reach = jest.fn(async (): Promise<unknown> => grown);
  const core = jest.fn(async (): Promise<unknown> => null);
  const sentFilters = () => search.mock.calls[0][0].query.bool.filter;

  beforeEach(async () => {
    jest.clearAllMocks();
    search.mockResolvedValue({
      aggregations: {},
      hits: { hits: [], total: { value: 0, relation: 'eq' } },
      _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
      timed_out: false,
      took: 1,
    });
    getSearchConfig.mockResolvedValue({});
    getSummaries.mockResolvedValue([KING]);
    searchHybrid.mockResolvedValue({ search: {}, facets: [] });
    buildPinsRequest.mockResolvedValue({
      request: { query: { match_all: {} } },
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SearchService,
        { provide: ElasticsearchService, useValue: { search } },
        {
          provide: TenantConfigService,
          useValue: { getFacets: jest.fn(async () => []), getSearchConfig },
        },
        {
          provide: OrchestrationConfigService,
          useValue: { getCustomAttributesByTenantId: jest.fn(async () => []) },
        },
        {
          provide: HybridSearchService,
          useValue: { searchHybrid, buildPinsRequest },
        },
        { provide: MetricsService, useValue: createMetricsServiceMock() },
        { provide: RegionService, useValue: { getSummaries } },
        { provide: RegionReachService, useValue: { reach, core } },
      ],
    }).compile();
    service = module.get(SearchService);
  });

  it('filters by the Region with the defaults and reports them', async () => {
    const response = await service.searchResources({
      headers,
      query: query({ region: ['county:53033'], coords: [-122, 47.5] }),
    });

    expect(sentFilters()).toContainEqual(
      SearchUtilsService.buildRegionFilter({
        regionIds: ['county:53033'],
        distance: 0,
        radiusMatch: 'located',
        unlocated: 'virtual',
      }),
    );
    expect(response.resolved_location).toEqual({
      regions: [KING],
      distance: 0,
      radius_match: 'located',
      unlocated: 'virtual',
    });
    expect(reach).not.toHaveBeenCalled();
  });

  it('matches service areas against the Region core (ISS-2954)', async () => {
    const kingCore = { type: 'Polygon', coordinates: [[[5, 5]]] };
    core.mockResolvedValueOnce(kingCore);
    await service.searchResources({
      headers,
      query: query({ region: ['county:53033'], coords: [-122, 47.5] }),
    });

    expect(core).toHaveBeenCalledWith('county:53033');
    expect(sentFilters()).toContainEqual(
      SearchUtilsService.buildRegionFilter({
        regionIds: ['county:53033'],
        distance: 0,
        radiusMatch: 'located',
        unlocated: 'virtual',
        cores: [kingCore],
      }),
    );
  });

  it('reaches distance miles past the Region with its grown outline', async () => {
    const response = await service.searchResources({
      headers,
      query: query({
        region: ['county:53033'],
        coords: [-122, 47.5],
        distance: 10,
      }),
    });

    expect(reach).toHaveBeenCalledWith('county:53033', 10);
    expect(sentFilters()).toContainEqual(
      SearchUtilsService.buildRegionFilter({
        regionIds: ['county:53033'],
        distance: 10,
        radiusMatch: 'located',
        unlocated: 'virtual',
        reach: [grown],
      }),
    );
    expect(response.resolved_location?.distance).toBe(10);
  });

  it('takes the tenant CMS defaults when the caller sends none', async () => {
    getSearchConfig.mockResolvedValue({
      radius_match: 'serving',
      unlocated_in_area_search: 'none',
    });

    const response = await service.searchResources({
      headers,
      query: query({ region: ['county:53033'] }),
    });

    expect(response.resolved_location).toMatchObject({
      radius_match: 'serving',
      unlocated: 'none',
    });
  });

  it('reads a cache written before unlocated_in_area_search existed', async () => {
    getSearchConfig.mockResolvedValue({
      include_unlocated_in_area_search: true,
    });

    const response = await service.searchResources({
      headers,
      query: query({ region: ['county:53033'] }),
    });

    expect(response.resolved_location?.unlocated).toBe('all');
  });

  it('falls back to virtual for an invalid tenant value', async () => {
    getSearchConfig.mockResolvedValue({ unlocated_in_area_search: 'some' });

    const response = await service.searchResources({
      headers,
      query: query({ region: ['county:53033'] }),
    });

    expect(response.resolved_location?.unlocated).toBe('virtual');
  });

  it('prefers the params the caller sends over the tenant defaults', async () => {
    getSearchConfig.mockResolvedValue({
      radius_match: 'serving',
      unlocated_in_area_search: 'all',
    });

    const response = await service.searchResources({
      headers,
      query: query({
        region: ['county:53033'],
        radius_match: 'located',
        unlocated: 'none',
      }),
    });

    expect(response.resolved_location).toMatchObject({
      radius_match: 'located',
      unlocated: 'none',
    });
  });

  it('falls back to located for an invalid tenant value', async () => {
    getSearchConfig.mockResolvedValue({ radius_match: 'everywhere' });

    const response = await service.searchResources({
      headers,
      query: query({ region: ['county:53033'] }),
    });

    expect(response.resolved_location?.radius_match).toBe('located');
  });

  it('rejects unknown Regions before searching', async () => {
    getSummaries.mockRejectedValue(new BadRequestException('Unknown'));

    await expect(
      service.searchResources({
        headers,
        query: query({ region: ['county:00000'] }),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(search).not.toHaveBeenCalled();
  });

  it('hands the area to hybrid search, ranking with no radius', async () => {
    await service.searchResources({
      headers,
      query: query({
        region: ['county:53033'],
        query_type: 'hybrid',
        distance: 25,
      }),
    });

    const call = searchHybrid.mock.calls[0][0];
    expect(call.area).toEqual({
      regionIds: ['county:53033'],
      distance: 25,
      radiusMatch: 'located',
      unlocated: 'virtual',
      reach: [grown],
    });
    expect(call.query.distance).toBe(0);
  });

  describe('a failed Region read (ISS-3390)', () => {
    const unreadable = new RegionReachService({
      get: async () => {
        throw new Error('ES down');
      },
    } as any);
    const region = { region: ['county:53033'], distance: 25 };

    it('keeps the search answer out of the CDN', async () => {
      reach.mockImplementationOnce(() => unreadable.reach('county:53033', 25));
      const response = await service.searchResources({
        headers,
        query: query(region),
      });
      expect(isMarkedNotStorable(response)).toBe(true);
    });

    it('keeps the map pins out of the CDN', async () => {
      core.mockImplementationOnce(() => unreadable.core('county:53033'));
      const response = await service.searchPins({
        headers,
        query: query(region),
      });
      expect(isMarkedNotStorable(response)).toBe(true);
    });

    it('leaves a complete answer storable', async () => {
      const response = await service.searchResources({
        headers,
        query: query(region),
      });
      const pins = await service.searchPins({ headers, query: query(region) });
      expect(isMarkedNotStorable(response)).toBe(false);
      expect(isMarkedNotStorable(pins)).toBe(false);
    });

    it('still counts for a caller that tracks degraded answers', async () => {
      core.mockImplementationOnce(() => unreadable.core('county:53033'));
      const { degraded } = await runTrackingDegraded(() =>
        service.searchPins({ headers, query: query(region) }),
      );
      expect(degraded).toBe(true);
    });
  });

  it('applies the area to map pins, ignoring area_match', async () => {
    await service.searchPins({
      headers,
      query: query({
        region: ['county:53033'],
        area_match: 'located',
        distance: 5,
      }),
    });

    const sent = JSON.stringify(search.mock.calls[0][0]);
    expect(sent).toContain(
      JSON.stringify(
        SearchUtilsService.buildRegionFilter({
          regionIds: ['county:53033'],
          distance: 5,
          radiusMatch: 'located',
          unlocated: 'virtual',
          reach: [grown],
        }),
      ),
    );
  });

  it('passes the ranking version to the pins request only when set', async () => {
    await service.searchPins({
      headers,
      query: query({ query_type: 'hybrid' }),
    });
    await service.searchPins({
      headers,
      query: query({ query_type: 'hybrid' }),
      rankingVersion: 'v2',
    });

    expect(buildPinsRequest.mock.calls[0][0].rankingVersion).toBeUndefined();
    expect(buildPinsRequest.mock.calls[1][0].rankingVersion).toBe('v2');
  });

  it('v2 pins ignore the tenant unlocated default; v1 pins keep it', async () => {
    getSearchConfig.mockResolvedValue({ unlocated_in_area_search: 'none' });
    await service.searchPins({
      headers,
      query: query({ query_type: 'hybrid', region: ['county:53033'] }),
    });
    await service.searchPins({
      headers,
      query: query({ query_type: 'hybrid', region: ['county:53033'] }),
      rankingVersion: 'v2',
    });

    expect(buildPinsRequest.mock.calls[0][0].area.unlocated).toBe('none');
    expect(buildPinsRequest.mock.calls[1][0].area.unlocated).toBe('virtual');
  });

  it('leaves a search without region untouched', async () => {
    const response = await service.searchResources({
      headers,
      query: query({ coords: [-122, 47.5], distance: 10 }),
    });

    expect(getSummaries).not.toHaveBeenCalled();
    expect(response.resolved_location).toBeUndefined();
  });

  it('gives an area search its own shard preference', async () => {
    await service.searchResources({ headers, query: query() });
    await service.searchResources({
      headers,
      query: query({ region: ['county:53033'] }),
    });
    await service.searchResources({
      headers,
      query: query({ region: ['county:53033'], distance: 10 }),
    });
    await service.searchResources({
      headers,
      query: query({ region: ['county:53033'], area_match: 'serving' }),
    });

    // area_match is ignored, so the last search shares the second's preference.
    const preferences = search.mock.calls.map(([r]) => r.preference);
    expect(new Set(preferences).size).toBe(3);
    expect(preferences[3]).toBe(preferences[1]);
  });
});
