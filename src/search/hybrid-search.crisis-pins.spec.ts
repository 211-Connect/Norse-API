import { Test, TestingModule } from '@nestjs/testing';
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

const taxonomyResponse = {
  hits: {
    hits: [
      { _id: 't1', _score: 0.9, _source: { code: 'BH-1800', name: 'Housing' } },
    ],
  },
};

const mainResponse = {
  took: 5,
  timed_out: false,
  _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
  hits: {
    total: { value: 10, relation: 'eq' },
    hits: [
      {
        _index: 'hybrid_search_resources_en',
        _id: 'doc-1',
        _score: 42,
        sort: [1.7e38, 7],
        _source: { name: 'Shelter', facets: {}, facets_en: {} },
      },
    ],
  },
  aggregations: {},
};

const ABUSE_CODE = 'RP-1500.1400-150';

describe('HybridSearchService - v2 crisis pins (ISS-2890)', () => {
  let service: HybridSearchService;
  let requests: any[];
  let fusedList: string[];
  let plainCrisisIds: string[];
  let selfHarmCrisisIds: string[];
  let crisisFails: boolean;
  let restrictAll: boolean;

  const hitsOf = (ids: string[]) => ({
    hits: { hits: ids.map((id) => ({ _id: id })) },
  });
  const isList = (r: any) =>
    (r._source === false || Array.isArray(r._source)) &&
    r.size === 100 &&
    r.min_score == null;
  const isCrisis = (r: any) =>
    isList(r) && JSON.stringify(r.query).includes('"RP-1500"');
  const hasAbuseMustNot = (r: any) => {
    const bool = r.query.script_score?.query.bool ?? r.query.bool;
    return JSON.stringify(bool.must_not ?? []).includes(ABUSE_CODE);
  };

  const build = async () => {
    requests = [];
    const esSearch = jest.fn((req: any) => {
      if (req.index === 'hybrid_taxonomies') {
        return Promise.resolve(taxonomyResponse);
      }
      requests.push(req);
      if (
        Array.isArray(req._source) &&
        req._source.includes('elig_restrictions')
      ) {
        return Promise.resolve({
          hits: {
            hits: req.query.ids.values.map((id: string) => ({
              _id: id,
              _source: restrictAll
                ? {
                    elig_status: 'labelled',
                    elig_restrictions: ['E-DIS-05:hiv'],
                  }
                : {},
            })),
          },
        });
      }
      if (isCrisis(req)) {
        if (crisisFails) return Promise.reject(new Error('crisis down'));
        return Promise.resolve(
          hitsOf(hasAbuseMustNot(req) ? selfHarmCrisisIds : plainCrisisIds),
        );
      }
      if (isList(req)) {
        return Promise.resolve(hitsOf(fusedList));
      }
      if (
        req.size === 0 &&
        req.track_total_hits === true &&
        req.aggs &&
        req.query?.bool?.filter &&
        !req.query.bool.filter.some((f: any) => f.ids)
      ) {
        return Promise.resolve({
          took: 7,
          timed_out: false,
          _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
          hits: { total: { value: 10, relation: 'eq' }, hits: [] },
          aggregations: { stats_agg: { buckets: [] } },
        });
      }
      const idsFilter = req.query?.bool?.filter?.find?.((f: any) => f.ids);
      if (idsFilter && req.size <= 25 && req.track_total_hits === false) {
        return Promise.resolve({
          took: 3,
          timed_out: false,
          _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
          hits: {
            hits: idsFilter.ids.values.map((id: string) => ({
              _index: 'hybrid_search_resources_en',
              _id: id,
              _source: { name: id, facets: {}, facets_en: {} },
            })),
          },
        });
      }
      return Promise.resolve(mainResponse);
    });

    const module: TestingModule = await Test.createTestingModule({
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
            getFacets: jest.fn().mockResolvedValue([]),
            getSearchConfig: jest.fn(() =>
              Promise.resolve({ pinned_resources_mode: 'ignore' }),
            ),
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

    service = module.get<HybridSearchService>(HybridSearchService);
    jest.spyOn(service, 'embedQuery').mockResolvedValue([0.1, 0.2, 0.3, 0.4]);
  };

  const baseQuery = {
    query: 'i dont want to be here anymore',
    page: 1,
    limit: 25,
    filters: {},
    distance: 0,
    taxonomy: [] as string[],
  } as any;

  const run = (
    extra: Record<string, unknown> = {},
    queryOverrides: Record<string, unknown> = {},
  ): Promise<any> =>
    service.searchHybrid({
      headers,
      query: { ...baseQuery, ...queryOverrides },
      rankingVersion: 'v2',
      ...extra,
    } as any);

  const crisisRequests = () => requests.filter(isCrisis);
  const mainRequest = () =>
    requests.find((r) => r.size === 25 && r.min_score == null);

  beforeEach(async () => {
    fusedList = ['a', 'b', 'c', 'd'];
    plainCrisisIds = ['x1', 'x2', 'x3', 'x4'];
    selfHarmCrisisIds = ['x1', 'x2', 'x3'];
    crisisFails = false;
    restrictAll = false;
    await build();
  });

  it('pins the crisis ids first on a fused v2 search and reports them', async () => {
    const result = await run({
      crisisPins: { count: 3, preferSelfHarm: false },
    });
    expect(crisisRequests()).toHaveLength(1);
    expect(JSON.stringify(crisisRequests()[0].query)).toContain('"RP-1500"');
    expect(crisisRequests()[0].query.script_score.script.source).toBe(
      "Math.max(0, cosineSimilarity(params.qv, 'embedding'))",
    );
    expect(mainRequest().query.pinned.ids).toEqual([
      'x1',
      'x2',
      'x3',
      'a',
      'b',
      'c',
      'd',
    ]);
    expect(result.crisisPinned).toEqual(['x1', 'x2', 'x3']);
  });

  it('never demotes a crisis pin when every other service is restricted and unmet', async () => {
    restrictAll = true;
    const result = await run({
      crisisPins: { count: 3, preferSelfHarm: false },
      needScores: [{ code: 'N-FOD-01', tier: 'tier2', score: 0.98 }],
      eligibility: { values: [] },
    });
    expect(
      requests.some(
        (r) =>
          Array.isArray(r._source) && r._source.includes('elig_restrictions'),
      ),
    ).toBe(true);
    expect(mainRequest().query.pinned.ids.slice(0, 3)).toEqual([
      'x1',
      'x2',
      'x3',
    ]);
    expect(result.crisisPinned).toEqual(['x1', 'x2', 'x3']);
  });

  it('sends no crisis query and returns no crisisPinned without the option', async () => {
    const result = await run();
    expect(crisisRequests()).toHaveLength(0);
    expect(result.crisisPinned).toBeUndefined();
    expect(result.crisisPinsFailed).toBeUndefined();
    expect(mainRequest().query.pinned.ids).toEqual(['a', 'b', 'c', 'd']);
  });

  it('never sends more than 100 pinned ids when the fused order is full', async () => {
    fusedList = Array.from({ length: 100 }, (_, i) => `f${i}`);
    await run({ crisisPins: { count: 3, preferSelfHarm: false } });
    const ids = mainRequest().query.pinned.ids;
    expect(ids).toHaveLength(100);
    expect(ids.slice(0, 3)).toEqual(['x1', 'x2', 'x3']);
  });

  it('keeps the search going and reports no pins when the crisis query rejects', async () => {
    crisisFails = true;
    const result = await run({
      crisisPins: { count: 3, preferSelfHarm: false },
    });
    expect(result.crisisPinned).toBeUndefined();
    expect(result.crisisPinsFailed).toBe(true);
    expect(mainRequest().query.pinned.ids).toEqual(['a', 'b', 'c', 'd']);
  });

  it('with preferSelfHarm the first query excludes abuse hotlines and the plain query fills the rest', async () => {
    selfHarmCrisisIds = ['x2'];
    plainCrisisIds = ['x1', 'x2', 'x3', 'x4'];
    const result = await run({
      crisisPins: { count: 3, preferSelfHarm: true },
    });
    const sent = crisisRequests();
    expect(sent).toHaveLength(2);
    expect(hasAbuseMustNot(sent[0])).toBe(true);
    expect(hasAbuseMustNot(sent[1])).toBe(false);
    expect(result.crisisPinned).toEqual(['x2', 'x1', 'x3']);
  });

  it('without preferSelfHarm no query has the abuse must_not', async () => {
    await run({ crisisPins: { count: 3, preferSelfHarm: false } });
    expect(crisisRequests().some(hasAbuseMustNot)).toBe(false);
  });

  it('with preferSelfHarm and enough ids sends one query', async () => {
    const result = await run({
      crisisPins: { count: 3, preferSelfHarm: true },
    });
    expect(crisisRequests()).toHaveLength(1);
    expect(result.crisisPinned).toEqual(['x1', 'x2', 'x3']);
  });

  it('on the unfused path the crisis ids lead the gated pinned ids', async () => {
    const result = await run(
      { crisisPins: { count: 3, preferSelfHarm: false } },
      { query: '' },
    );
    const gatedTier = mainRequest().query.bool.should.find(
      (c: any) => c.constant_score?.filter?.ids,
    );
    expect(gatedTier.constant_score.filter.ids.values).toEqual([
      'x1',
      'x2',
      'x3',
    ]);
    expect(result.crisisPinned).toEqual(['x1', 'x2', 'x3']);
  });
});
