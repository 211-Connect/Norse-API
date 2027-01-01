import { RegionReachService, RegionService } from 'src/region/internal';
// `@arcjet/nest` ships ESM only; the guard decorator only needs the token.
jest.mock('@arcjet/nest', () => ({ ARCJET: 'ARCJET' }));

import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { createMetricsServiceMock } from 'src/metrics/testing/metrics-service.mock';
import { createUsageMetricsServiceMock } from 'src/metrics/testing/usage-metrics-service.mock';
import { UsageMetricsService } from 'src/metrics/usage-metrics.service';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { TenantConfigService } from '../cms-config/tenant-config.service';
import { OrchestrationConfigService } from '../cms-config/orchestration-config.service';
import { HybridSearchV1Service } from './hybrid-search-v1.service';
import { AiSearchService } from './ai-search.service';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { Request } from 'express';
import { MetricsService } from 'src/metrics/metrics.service';
import { SearchEventService } from 'src/analytics/v2/events/search-event.service';

describe('SearchController', () => {
  let controller: SearchController;
  let module: TestingModule;
  let usageMetrics: { recordSearchRequest: jest.Mock };

  beforeEach(async () => {
    module = await Test.createTestingModule({
      controllers: [SearchController],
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
          provide: HybridSearchV1Service,
          useValue: {
            search: jest.fn(),
          },
        },
        {
          provide: AiSearchService,
          useValue: {
            predict: jest.fn(),
            reRank: jest.fn(),
          },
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
          provide: UsageMetricsService,
          useValue: createUsageMetricsServiceMock(),
        },
        {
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
        {
          provide: SearchEventService,
          useValue: { recordV1: jest.fn() },
        },
      ],
    }).compile();

    controller = module.get<SearchController>(SearchController);
    usageMetrics = module.get(
      UsageMetricsService,
    ) as unknown as typeof usageMetrics;
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  const headers = { 'x-tenant-id': 'tenant-1', 'accept-language': 'es' };
  const req = {
    tenantId: 'tenant-1',
    headers: { 'accept-language': 'es-MX' },
  } as unknown as Request;

  it('records one search request when the search returns hits', async () => {
    jest.spyOn(module.get(SearchService), 'searchResources').mockResolvedValue({
      search: { hits: { total: { value: 2 }, hits: [] } },
    } as never);

    await controller.getResources(
      headers,
      { query: 'housing', query_type: 'text' } as never,
      req,
    );

    expect(usageMetrics.recordSearchRequest).toHaveBeenCalledTimes(1);
    expect(usageMetrics.recordSearchRequest).toHaveBeenCalledWith(
      { tenantId: 'tenant-1', acceptLanguage: 'es-MX' },
      'keyword',
      'results',
    );
  });

  it('writes one search event with the query and the response', async () => {
    const response = { search: { hits: { total: { value: 0 }, hits: [] } } };
    jest
      .spyOn(module.get(SearchService), 'searchResources')
      .mockResolvedValue(response as never);
    const query = { query: 'housing', query_type: 'text' } as never;

    await controller.getResources(headers, query, req);

    const recordV1 = module.get(SearchEventService).recordV1 as jest.Mock;
    expect(recordV1).toHaveBeenCalledTimes(1);
    expect(recordV1).toHaveBeenCalledWith(req, {
      acceptLanguage: 'es',
      query,
      response,
      startedAt: expect.any(Number),
    });
  });

  it('writes no search event when the search fails', async () => {
    jest
      .spyOn(module.get(SearchService), 'searchResources')
      .mockRejectedValue(new Error('boom'));

    await expect(
      controller.getResources(headers, { query: '' } as never, req),
    ).rejects.toThrow('boom');

    expect(module.get(SearchEventService).recordV1).not.toHaveBeenCalled();
  });

  it('the deprecated POST /search writes no search event', async () => {
    jest
      .spyOn(module.get(SearchService), 'searchResources')
      .mockResolvedValue({ search: { hits: { hits: [] } } } as never);
    const postReq = {
      ...req,
      headers: { ...req.headers, 'content-type': 'application/json' },
    } as unknown as Request;

    await controller.getResourcesPost(
      headers,
      {} as never,
      {} as never,
      postReq,
    );

    expect(module.get(SearchEventService).recordV1).not.toHaveBeenCalled();
  });

  it('records an error outcome when the search rejects', async () => {
    jest
      .spyOn(module.get(SearchService), 'searchResources')
      .mockRejectedValue(new Error('boom'));

    await expect(
      controller.getResources(
        headers,
        { query: '', query_type: 'text' } as never,
        req,
      ),
    ).rejects.toThrow('boom');

    expect(usageMetrics.recordSearchRequest).toHaveBeenCalledTimes(1);
    expect(usageMetrics.recordSearchRequest).toHaveBeenCalledWith(
      { tenantId: 'tenant-1', acceptLanguage: 'es-MX' },
      'match_all',
      'error',
    );
  });
  // ISS-2915: the search ID is the request ID of the search call.
  describe('x-search-id', () => {
    const requestId = '01938f6a-7b2c-7d3e-8f40-123456789abc';
    const withResponse = (extra: Record<string, unknown> = {}) => {
      const setHeader = jest.fn();
      const searchReq = {
        ...req,
        ...extra,
        id: requestId,
        res: { setHeader },
      } as unknown as Request;
      return { searchReq, setHeader };
    };

    afterEach(() => jest.restoreAllMocks());

    beforeEach(() => {
      jest
        .spyOn(module.get(SearchService), 'searchResources')
        .mockResolvedValue({
          search: { hits: { total: { value: 0 }, hits: [] } },
        } as never);
    });

    it('GET /search sets x-search-id to the request ID', async () => {
      const { searchReq, setHeader } = withResponse();
      await controller.getResources(
        headers,
        { query: 'housing', query_type: 'text' } as never,
        searchReq,
      );
      expect(setHeader).toHaveBeenCalledWith('x-search-id', requestId);
    });

    it('POST /search sets x-search-id to the request ID', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const { searchReq, setHeader } = withResponse({
        headers: { 'content-type': 'application/json' },
      });
      await controller.getResourcesPost(
        headers,
        { query: 'housing', query_type: 'text' } as never,
        {} as never,
        searchReq,
      );
      expect(setHeader).toHaveBeenCalledWith('x-search-id', requestId);
    });
  });
});
