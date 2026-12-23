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
  if (req.search_after && from > 0) {
    return Promise.reject(new Error('from must be 0 with search_after'));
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
  let search: jest.Mock;
  let getSearchConfig: jest.Mock;

  beforeEach(async () => {
    search = jest.fn(fakeSearch);
    getSearchConfig = jest.fn().mockResolvedValue({});
    const module = await Test.createTestingModule({
      providers: [
        HybridSearchService,
        {
          provide: ElasticsearchService,
          useValue: {
            search,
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
            getSearchConfig,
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

  it('skips to a deep page without reading the rows before it', async () => {
    await pageOf(157, 100);
    const skips = search.mock.calls
      .map(([sent]) => sent)
      .filter((sent) => sent._source === false);
    expect(skips.map((sent) => sent.size)).toEqual([1, 5_600]);
    expect(skips.map((sent) => sent.filter_path)).toEqual([
      'hits.hits.sort,timed_out,_shards.failed',
      'hits.hits.sort,timed_out,_shards.failed',
    ]);
  });

  it.each([
    ['timed out', { timed_out: true }],
    ['lost a shard', { _shards: { failed: 1 } }],
  ])('fails a deep page when a skip read %s', async (_label, partial) => {
    search.mockImplementation(async (sent: any) => {
      const response = await fakeSearch(sent);
      return sent._source === false ? { ...response, ...partial } : response;
    });
    await expect(pageOf(157, 100)).rejects.toThrow('partial');
  });

  it('gives an empty page with the total past the end', async () => {
    expect(await pageOf(100_000, 300)).toEqual({ total: TOTAL, ids: [] });
  });

  describe('default order with no text', () => {
    const coords = ['-122.3', '47.6'];
    const sortOf = async (
      over: Record<string, unknown>,
      rankingVersion: 'v1' | 'v2' = 'v2',
      selectedNeeds?: string[],
      regionIds?: string[],
    ) => {
      await service.searchHybrid({
        headers,
        query: {
          query: '',
          page: 1,
          limit: 10,
          sort: 'relevance',
          ...over,
        } as any,
        rankingVersion,
        selectedNeeds,
        area: regionIds && ({ regionIds } as any),
      });
      const request = search.mock.calls
        .map(([sent]) => sent)
        .find((sent) => sent.index !== 'hybrid_taxonomies' && sent.size === 10);
      return (request.sort as unknown[]).map((tier) =>
        typeof tier === 'string' ? tier : Object.keys(tier as object)[0],
      );
    };
    const pins = ['pinned', 'priority'];
    const aToZ = [
      ...pins,
      'organization.name.lc',
      'name.lc',
      'service_at_location_id',
    ];
    const nearest = [...pins, '_geo_distance', 'service_at_location_id'];

    it.each([
      ['blank', {}, aToZ],
      ['blank with a point', { coords }, nearest],
      ['taxonomy with a point', { taxonomy: ['BD-1800'], coords }, nearest],
      ['taxonomy without a point', { taxonomy: ['BD-1800'] }, aToZ],
      [
        'taxonomy with no sort sent',
        { taxonomy: ['BD-1800'], coords, sort: undefined },
        nearest,
      ],
    ])(
      '%s: pinned lead, then the no-text order',
      async (_label, over, expected) => {
        expect(await sortOf(over)).toEqual(expected);
      },
    );

    it.each([
      ['blank', {}, aToZ],
      ['taxonomy', { taxonomy: ['BD-1800'] }, nearest],
    ])(
      '%s in a region with a point: region alone stays A-Z',
      async (_label, over, expected) => {
        expect(
          await sortOf({ ...over, coords }, 'v2', undefined, ['state:WA']),
        ).toEqual(expected);
      },
    );

    it('leaves out the pin tiers for a tenant that ignores pins', async () => {
      getSearchConfig.mockResolvedValue({ pinned_resources_mode: 'ignore' });
      expect(await sortOf({})).toEqual(aToZ.slice(pins.length));
    });

    it('keeps a sort the caller chose', async () => {
      expect(await sortOf({ sort: 'name', coords })).toEqual([
        'name.lc',
        'service_at_location_id',
      ]);
    });

    it('keeps relevance for picked needs, which order by their lists', async () => {
      expect(await sortOf({}, 'v2', ['N-HOU'])).toEqual([
        '_score',
        'service_at_location_id',
      ]);
    });

    it('leaves the v1 order as it was', async () => {
      expect(await sortOf({ coords }, 'v1')).toEqual([
        '_score',
        'service_at_location_id',
      ]);
    });
  });
});
