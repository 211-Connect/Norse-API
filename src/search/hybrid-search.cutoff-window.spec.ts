import { CRISIS_POOL } from 'src/v2/search/crisis-pool';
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
    total: { value: 1234, relation: 'eq' },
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

const STRONG = 30;
const TOTAL = 60;
const IDS = Array.from({ length: TOTAL }, (_, i) => `k${i}`);
const STRONG_IDS = IDS.slice(0, STRONG);
const WEAK_IDS = IDS.slice(STRONG);

type Mode = 'ok' | 'reject-all' | 'reject-vector' | 'empty';

describe('HybridSearchService, fused-window relevance cut', () => {
  let service: HybridSearchService;
  let requests: any[];
  let mode: Mode;
  let flag: boolean | undefined;
  let narrowKeeps: string[] = [];

  const isList = (r: any) =>
    (r._source === false || Array.isArray(r._source?.includes)) &&
    r.size === 100 &&
    !Array.isArray(r.sort);
  const isNarrow = (r: any) =>
    r._source === false &&
    r.track_total_hits === false &&
    r.size !== 100 &&
    r.query?.bool?.filter?.some?.((f: any) => f.ids);
  const isCrisis = (r: any) =>
    isList(r) && JSON.stringify(r.query).includes('"RP-1500"');
  const kindOf = (r: any) =>
    r.query.script_score
      ? r.query.script_score.query.bool.should
        ? 'taxonomy'
        : 'vector'
      : 'keyword';
  const isProbeHead = (r: any) =>
    r.track_total_hits === true && r.size === 21 && r._source === false;
  const mainFilterOf = (r: any) =>
    r.query.pinned ? r.query.pinned.organic.bool.filter : r.query.bool.filter;

  const scored = (kind: string) =>
    IDS.map((id, i) => ({
      _id: id,
      _score:
        kind === 'keyword' ? (i < STRONG ? 10 : 1) : i < STRONG ? 0.1 : 0.001,
    }));

  const build = async () => {
    requests = [];
    const esSearch = jest.fn((req: any) => {
      if (req.index === 'hybrid_taxonomies') {
        return Promise.resolve(taxonomyResponse);
      }
      requests.push(req);
      if (isNarrow(req)) {
        return Promise.resolve({
          hits: { hits: narrowKeeps.map((id) => ({ _id: id })) },
        });
      }
      if (isCrisis(req)) {
        return Promise.resolve({
          hits: { hits: [{ _id: 'x1', _score: 0.5 }, { _id: 'x2' }] },
        });
      }
      if (isList(req) && JSON.stringify(req.query).includes('crisis_p')) {
        return Promise.resolve({ hits: { hits: [] } });
      }
      if (isList(req)) {
        if (mode === 'reject-all') {
          return Promise.reject(new Error('es down'));
        }
        const kind = kindOf(req);
        if (mode === 'reject-vector' && kind === 'vector') {
          return Promise.reject(new Error('vector down'));
        }
        if (mode === 'empty') return Promise.resolve({ hits: { hits: [] } });
        if (kind === 'taxonomy') return Promise.resolve({ hits: { hits: [] } });
        return Promise.resolve({ hits: { hits: scored(kind) } });
      }
      if (req._source === false && req.size === 21) {
        return Promise.resolve({
          hits: {
            total: { value: 1234, relation: 'eq' },
            hits: Array.from({ length: 21 }, (_, i) => ({
              _id: i === 0 ? 'top' : `rank-${i}`,
              _score: i === 0 ? 100 : 20,
            })),
          },
        });
      }
      if (req.size === 0 && req.min_score != null) {
        return Promise.resolve({
          hits: { total: { value: 18, relation: 'eq' }, hits: [] },
        });
      }
      if (req.min_score != null && Array.isArray(req._source)) {
        return Promise.resolve({
          hits: {
            hits: Array.from({ length: req.size }, (_, i) => ({
              _id: `keep-${i}`,
              _score: req.min_score,
              _source: { service_id: `svc-${i}` },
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
          useValue: {
            search: esSearch,
            count: jest.fn(),
            indices: { existsAlias: jest.fn().mockResolvedValue(false) },
          },
        },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'EMBEDDING_BASE_URL') return 'https://embed.example';
              if (key === 'EMBEDDING_MODEL') return 'model-x';
              if (key === 'RUNPOD_API_KEY') return 'key';
              if (key === 'NEED_BOOST_ENABLED') return 'false';
              return undefined;
            }),
          },
        },
        {
          provide: TenantConfigService,
          useValue: {
            getFacets: jest.fn().mockResolvedValue([]),
            getSearchConfig: jest.fn(() => Promise.resolve({})),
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
    query: 'food shelf',
    page: 1,
    limit: 25,
    filters: {},
    distance: 0,
    taxonomy: [] as string[],
  } as any;

  const run = (
    queryOverrides: Record<string, unknown> = {},
    extra: Record<string, unknown> = {},
  ): Promise<any> =>
    service.searchHybrid({
      headers,
      query: { ...baseQuery, ...queryOverrides },
      rankingVersion: 'v2',
      ...(flag !== undefined && { fusedCutoff: flag }),
      ...extra,
    } as any);

  const mainRequest = () =>
    requests.find((r) => r.size === 25 && r.min_score == null);
  const probeRequests = () => requests.filter(isProbeHead);
  const sortedRequests = () => requests.map((r) => JSON.stringify(r)).sort();

  beforeEach(async () => {
    mode = 'ok';
    flag = true;
    narrowKeeps = [];
    await build();
  });

  it('a) fusedCutoff on: no probe, the weak tail leaves the page ids, the cut is reported', async () => {
    const response = await run({ relevance_cutoff: 'on' });

    expect(probeRequests()).toHaveLength(0);
    expect(requests.some((r) => r.min_score != null)).toBe(false);
    const main = mainRequest();
    const idsFilter = mainFilterOf(main).find((f: any) => f.ids);
    expect(idsFilter.ids.values).toEqual(STRONG_IDS);
    for (const id of WEAK_IDS) {
      expect(main.query.pinned.ids).not.toContain(id);
    }
    expect(main.query.pinned.ids).toEqual(STRONG_IDS);
    expect(response.relevance_cutoff).toMatchObject({
      applied: true,
      kept: STRONG,
      matched_before_cutoff: TOTAL,
    });
  });

  it('a2) fusedCutoff absent (default on): no probe, the same fused cut as fusedCutoff true', async () => {
    flag = undefined;
    await build();
    const response = await run({ relevance_cutoff: 'on' });

    expect(probeRequests()).toHaveLength(0);
    expect(mainRequest().query.pinned.ids).toEqual(STRONG_IDS);
    expect(response.relevance_cutoff).toMatchObject({
      applied: true,
      kept: STRONG,
    });
  });

  it('b) crisis pins outside the kept set stay in the page ids', async () => {
    await run(
      { relevance_cutoff: 'on' },
      { crisisPins: { count: 2, pool: CRISIS_POOL } },
    );

    expect(probeRequests()).toHaveLength(0);
    expect(mainRequest().query.pinned.ids).toEqual(['x1', 'x2', ...STRONG_IDS]);
  });

  it('b2) a facet filter that empties the kept set keeps the crisis pins', async () => {
    narrowKeeps = [];
    await run(
      { relevance_cutoff: 'on', filters: { languages: 'Spanish' } },
      { crisisPins: { count: 2, preferSelfHarm: false, pool: CRISIS_POOL } },
    );

    const main = mainRequest();
    expect(main.query.pinned.ids).toEqual(['x1', 'x2']);
    expect(JSON.stringify(main.query)).not.toContain('"ids":{"values":[]}');
  });

  it('b3) a facet filter that empties the kept set with no pins leaves an empty page', async () => {
    narrowKeeps = [];
    await run({ relevance_cutoff: 'on', filters: { languages: 'Spanish' } });

    expect(JSON.stringify(mainRequest().query)).toContain(
      '"ids":{"values":[]}',
    );
  });

  it('c) fusedCutoff false: the probe runs and nothing is cut by list scores', async () => {
    flag = false;
    await build();
    const response = await run({ relevance_cutoff: 'on' });

    expect(probeRequests()).toHaveLength(1);
    expect(response.relevance_cutoff.matched_before_cutoff).toBe(1234);
    const idsFilter = mainFilterOf(mainRequest()).find((f: any) => f.ids);
    expect(idsFilter.ids.values).not.toEqual(STRONG_IDS);
  });

  it('d) relevance_cutoff off: the requests are the same with fusedCutoff true or false', async () => {
    await run({ relevance_cutoff: 'off' });
    const withFlag = sortedRequests();
    expect(probeRequests()).toHaveLength(0);

    flag = false;
    await build();
    await run({ relevance_cutoff: 'off' });

    expect(sortedRequests()).toEqual(withFlag);
  });

  it('e) every list rejects: the probe runs as a fallback and its cutoff is returned', async () => {
    mode = 'reject-all';
    const response = await run({ relevance_cutoff: 'on' });

    expect(probeRequests()).toHaveLength(1);
    expect(response.relevance_cutoff.matched_before_cutoff).toBe(1234);
  });

  it('f) the vector list fails: no cut from the keyword list alone, the probe runs', async () => {
    mode = 'reject-vector';
    const response = await run({ relevance_cutoff: 'on' });

    expect(probeRequests()).toHaveLength(1);
    expect(response.relevance_cutoff.matched_before_cutoff).toBe(1234);
  });

  it('g) the lists succeed with no hits: no probe, nothing to cut', async () => {
    mode = 'empty';
    const response = await run({ relevance_cutoff: 'on' });

    expect(probeRequests()).toHaveLength(0);
    expect(response.relevance_cutoff).toMatchObject({
      applied: false,
      reason: 'below_min_keep',
      kept: 0,
    });
  });

  describe('nearest first uses the strict cut', () => {
    const POINT = { coords: [-93.1, 44.9], distance: 25 };
    const cutScoreOf = async (q: Record<string, unknown>) =>
      (await run({ relevance_cutoff: 'on', ...q })).relevance_cutoff
        .cutoff_score;

    it('n1) sort distance with a point cuts at 0.5 of the top score, relevance at 0.2', async () => {
      const relevance = await cutScoreOf({ ...POINT, sort: 'relevance' });
      const nearest = await cutScoreOf({ ...POINT, sort: 'distance' });
      expect(nearest / relevance).toBeCloseTo(2.5, 5);
    });

    it('n2) sort distance without a point keeps the relevance cut', async () => {
      const relevance = await cutScoreOf({ sort: 'relevance' });
      expect(await cutScoreOf({ sort: 'distance' })).toBe(relevance);
    });
  });
});
