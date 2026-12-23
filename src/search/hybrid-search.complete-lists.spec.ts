import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { HybridSearchService } from './hybrid-search.service';
import { TenantConfigService } from '../cms-config/tenant-config.service';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { createMetricsServiceMock } from 'src/metrics/testing/metrics-service.mock';
import { MetricsService } from 'src/metrics/metrics.service';

const headers = {
  'x-tenant-id': 'tenant-a',
  'accept-language': 'en',
} as any;

const TOTAL = 15_695;
const ids = Array.from(
  { length: TOTAL },
  (_, i) => `doc-${String(i).padStart(5, '0')}`,
);

const fakeSearch = (req: any) => {
  if (req.index === 'hybrid_taxonomies') {
    return Promise.resolve({ hits: { hits: [] } });
  }
  const from = req.from ?? 0;
  const size = req.size ?? 10;
  if (from + size > 10_000) {
    return Promise.reject(new Error('Result window is too large'));
  }
  const after = req.search_after
    ? ids.indexOf(req.search_after[0] as string) + 1
    : 0;
  return Promise.resolve({
    took: 1,
    timed_out: false,
    _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
    hits: {
      total: { value: TOTAL, relation: 'eq' },
      hits: ids.slice(after + from, after + from + size).map((id) => ({
        _index: 'i',
        _id: id,
        _source: { name: id, facets: {} },
        sort: [id],
      })),
    },
    aggregations: {},
  });
};

describe('HybridSearchService, complete lists with no text', () => {
  let service: HybridSearchService;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        HybridSearchService,
        {
          provide: ElasticsearchService,
          useValue: {
            search: jest.fn(fakeSearch),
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
            getFacets: jest.fn().mockResolvedValue([]),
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
  });

  const pageOf = async (page: number, limit: number) => {
    const res = await service.searchHybrid({
      headers,
      query: { query: '', page, limit, sort: 'organization' } as any,
      rankingVersion: 'v2',
    });
    return {
      total: (res.search.hits.total as { value: number }).value,
      ids: res.search.hits.hits.map((h) => h._id),
    };
  };

  it('walks every page to the last row, past the 10,000 window, with no repeat', async () => {
    const seen: string[] = [];
    for (let page = 1; page <= Math.ceil(TOTAL / 300); page++) {
      const { total, ids: got } = await pageOf(page, 300);
      expect(total).toBe(TOTAL);
      seen.push(...(got as string[]));
    }
    expect(seen).toEqual(ids);
  });

  it('reads a page deep past two windows of rows', async () => {
    expect((await pageOf(157, 100)).ids).toEqual(ids.slice(15_600));
  });

  it('gives an empty page with the total past the end', async () => {
    expect(await pageOf(100_000, 300)).toEqual({ total: TOTAL, ids: [] });
  });
});
