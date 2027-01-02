import { withDocValueReads } from './testing/doc-value-reads';
import {
  noteDegraded,
  runTrackingDegraded,
} from 'src/common/degraded/degraded-scope';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { v1Of } from './testing/v1-of';
import { HybridSearchService } from './hybrid-search.service';
import { needMemberFilter } from './internal/search-scope';
import { TenantConfigService } from '../cms-config/tenant-config.service';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { createMetricsServiceMock } from 'src/metrics/testing/metrics-service.mock';
import { MetricsService } from 'src/metrics/metrics.service';
import { reciprocalRankFusionScored } from './internal/ranking/rank-fusion';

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
        _source: { name: 'Shelter', facets: {}, facets_en: {} },
      },
    ],
  },
  aggregations: {},
};

type Mode = 'ok' | 'reject-vector' | 'reject-keyword' | 'reject-page';

// Lists as Elasticsearch would return them. Hand-worked RRF (k = 60):
//   b = 1/62 + 1/61 = 0.032522
//   a = 1/61 + 1/63 = 0.032266
//   c = 1/63 + 1/61 = 0.032266 (ties a; a's best rank is in an earlier list)
//   d = 1/62        = 0.016129
const KEYWORD = ['a', 'b', 'c'];
const VECTOR = ['b', 'd', 'a'];
const TAXONOMY = ['c'];
const NEED = ['n1'];

describe('HybridSearchService — early retrieval start', () => {
  let service: HybridSearchService;
  let requests: any[];
  let mode: Mode;
  let enabled: string | undefined;
  let taxonomyGate: Promise<void> | undefined;
  let rarityGate: Promise<void> | undefined;
  let searchConfig: Record<string, unknown>;
  let facetsImpl: () => Promise<unknown[]>;

  const hitsOf = (ids: string[]) => ({
    hits: { hits: ids.map((id) => ({ _id: id })) },
  });
  const isList = (r: any) =>
    (r._source === false || Array.isArray(r._source?.includes)) &&
    (r.size === 100 || r.stored_fields === '_none_');
  const kindOf = (r: any) =>
    r.query.script_score
      ? r.query.script_score.query.bool.should
        ? 'taxonomy'
        : 'vector'
      : r.query.bool.should?.[0]?.rank_feature
        ? 'need'
        : 'keyword';

  let localUrl: string | undefined;
  const build = async () => {
    requests = [];
    const esSearch = jest.fn((req: any) => {
      if (req.index === 'hybrid_taxonomies') {
        requests.push(req);
        return taxonomyGate
          ? taxonomyGate.then(() => taxonomyResponse)
          : Promise.resolve(taxonomyResponse);
      }
      requests.push(req);

      if (isList(req)) {
        const kind = kindOf(req);
        if (kind === 'vector' && mode === 'reject-vector') {
          return Promise.reject(new Error('es down'));
        }
        if (kind === 'keyword' && mode === 'reject-keyword') {
          return Promise.reject(new Error('es down'));
        }
        if (kind === 'need') {
          return Promise.resolve({
            hits: {
              hits: NEED.map((id) => ({
                _id: id,
                _source: {
                  sune_need_weights: { 'N-01': 0.95, 'N-FOD-01': 0.95 },
                },
              })),
            },
          });
        }
        return Promise.resolve(
          hitsOf(
            kind === 'keyword'
              ? KEYWORD
              : kind === 'vector'
                ? VECTOR
                : TAXONOMY,
          ),
        );
      }
      // relevance cutoff probe: head (size 21), count, survivors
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
      // need-boost top-score head call
      if (req._source === false && req.size === 1) {
        return Promise.resolve({
          hits: { hits: [{ _id: 'top', _score: 200 }] },
        });
      }
      // fused page fast path: stats request (totals and facets)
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
          hits: { total: { value: 1234, relation: 'eq' }, hits: [] },
          aggregations: { stats_agg: { buckets: [] } },
        });
      }
      // fused page fast path: the page by id, returned in reversed order
      const idsFilter = req.query?.bool?.filter?.find?.((f: any) => f.ids);
      if (idsFilter && req.size <= 25 && req.track_total_hits === false) {
        if (mode === 'reject-page') {
          return Promise.reject(new Error('page down'));
        }
        return Promise.resolve({
          took: 3,
          timed_out: false,
          _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
          hits: {
            hits: [...idsFilter.ids.values].reverse().map((id: string) => ({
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
          useValue: {
            search: withDocValueReads(esSearch),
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
              if (key === 'NEED_BOOST_ENABLED') return enabled;
              if (key === 'EMBEDDING_LOCAL_BASE_URL') return localUrl;
              return undefined;
            }),
          },
        },
        {
          provide: TenantConfigService,
          useValue: {
            getFacets: jest.fn(() => facetsImpl()),
            getSearchConfig: jest.fn(() => Promise.resolve(searchConfig)),
          },
        },
        {
          provide: RequestCacheService,
          useValue: {
            getOrSet: jest.fn((_k: any, f: any) => f()),
            getMany: jest.fn((keys: string[]) =>
              (rarityGate ?? Promise.resolve()).then(() =>
                keys.map(() => undefined),
              ),
            ),
            setMany: jest.fn().mockResolvedValue(undefined),
            deleteMany: jest.fn().mockResolvedValue(undefined),
          },
        },
        { provide: MetricsService, useValue: createMetricsServiceMock() },
      ],
    }).compile();

    service = module.get<HybridSearchService>(HybridSearchService);
    const stage = (service as any).runClassifyIndependentStage.bind(service);
    jest
      .spyOn(service as any, 'runClassifyIndependentStage')
      .mockImplementation((o: any, r: any) => stage(o, r));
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

  const options = (extra: Record<string, unknown> = {}) =>
    ({
      headers,
      query: { ...baseQuery },
      ...extra,
    }) as any;
  const tick = () => new Promise((r) => setImmediate(r));
  const isStats = (r: any) =>
    r.size === 0 &&
    r.track_total_hits === true &&
    r.aggs &&
    r.query?.bool?.filter;

  beforeEach(async () => {
    mode = 'ok';
    enabled = undefined;
    localUrl = undefined;
    taxonomyGate = undefined;
    rarityGate = undefined;
    searchConfig = {};
    facetsImpl = () => Promise.resolve([]);
    await build();
  });

  it('sends the lists and the taxonomy lookup before searchHybrid runs; no stats request', async () => {
    service.startEarlyRetrieval(options());
    await tick();

    // The taxonomy list waits for the taxonomy lookup, not for classify. The
    // need list waits for the need scores, which arrive with classify.
    expect(requests.filter(isList).map(kindOf).sort()).toEqual([
      'keyword',
      'taxonomy',
      'vector',
    ]);
    expect(requests.filter(isStats)).toHaveLength(0);
    expect(requests.some((r) => r.index === 'hybrid_taxonomies')).toBe(true);
  });

  it('sends the same Elasticsearch requests with and without the early handle', async () => {
    const without = await service.searchHybrid(options());
    const requestsWithout = [...requests];

    requests.length = 0;
    const opts = options();
    const early = service.startEarlyRetrieval(opts);
    const withEarly = await service.searchHybrid({
      ...opts,
      needScores: [],
      early,
    });

    const key = (r: any) => JSON.stringify(r);
    expect(requests.map(key).sort()).toEqual(requestsWithout.map(key).sort());
    expect(requests.length).toBe(requestsWithout.length);
    expect(withEarly).toEqual(without);
  });

  it('keeps the page and need-list requests identical when needs arrive after the early start', async () => {
    const needScores = [{ code: 'N-01', tier: 'tier1', score: 1 }];
    enabled = 'true';
    await build();
    const run = (early: boolean) => {
      requests = [];
      const opts = options({ needScores, selectedNeeds: ['N-01'] });
      return service
        .searchHybrid(
          early ? { ...opts, early: service.startEarlyRetrieval(opts) } : opts,
        )
        .then((res) => ({ res, sent: requests.map((r) => JSON.stringify(r)) }));
    };
    const a = await run(false);
    const b = await run(true);
    expect(b.sent.sort()).toEqual(a.sent.sort());
    expect(b.res).toEqual(a.res);
  });

  describe('inner caches never keep a degraded value', () => {
    const coalescingCache = () => {
      const stored = new Map<string, unknown>();
      const inflight = new Map<string, Promise<unknown>>();
      const getOrSet = jest.fn((key: string, factory: () => Promise<any>) => {
        if (stored.has(key)) return Promise.resolve(stored.get(key));
        if (!inflight.has(key)) {
          inflight.set(
            key,
            factory()
              .then((value) => (stored.set(key, value), value))
              .finally(() => inflight.delete(key)),
          );
        }
        return inflight.get(key)!;
      });
      (service as any).requestCacheService.getOrSet = getOrSet;
      return stored;
    };
    const probeKeys = (stored: Map<string, unknown>) =>
      [...stored.keys()].filter((k) => !k.startsWith('hybrid_alias_exists'));
    const search = (
      searchOf = (o: any): Promise<unknown> => service.searchHybrid(o),
    ) =>
      runTrackingDegraded(() =>
        searchOf(
          options({
            query: { ...baseQuery, relevance_cutoff: 'on' },
          }),
        ),
      );
    const stubProbe = (degraded: boolean) => {
      jest.spyOn(service as any, 'getWordRarity').mockResolvedValue({
        words: {},
        splits: [],
        typoClauses: true,
        unknown: [],
      });
      return jest
        .spyOn(service as any, 'probeRelevanceCutoff')
        .mockImplementation(async () => {
          await tick();
          if (degraded) noteDegraded();
          return { keptIds: null, cutoff: { applied: false } };
        });
    };

    it('marks every request that shares a degraded cutoff probe, and stores none', async () => {
      const stored = coalescingCache();
      const probe = stubProbe(true);
      jest
        .spyOn(service as any, 'fetchRankedList')
        .mockRejectedValue(new Error('es down'));
      const together = await Promise.all([search(), search()]);
      const later = await search();
      expect([...together, later].map((r) => r.degraded)).toEqual([
        true,
        true,
        true,
      ]);
      expect(probe).toHaveBeenCalledTimes(2);
      expect(probeKeys(stored)).toEqual([]);
    });

    it('still caches a complete cutoff probe', async () => {
      const stored = coalescingCache();
      const probe = stubProbe(false);
      const v1 = (o: any) => v1Of(service).search(o);
      await search(v1);
      await expect(search(v1)).resolves.toMatchObject({ degraded: false });
      expect(probe).toHaveBeenCalledTimes(1);
      expect(probeKeys(stored)).toHaveLength(1);
    });

    it.each([
      [false, 1],
      [true, 0],
    ])(
      'stores word rarity only from a complete answer (partial %s)',
      async (partial, stored) => {
        const setMany = jest.fn().mockResolvedValue(undefined);
        (service as any).requestCacheService.setMany = setMany;
        (service as any).elasticsearchService.search = jest
          .fn()
          .mockResolvedValue({
            timed_out: partial,
            _shards: { failed: 0 },
            hits: { total: { value: 10 } },
            aggregations: {
              df: { buckets: { w0: { doc_count: 2 }, c0: { doc_count: 2 } } },
              i: { buckets: { g0: { doc_count: 2 } } },
            },
            suggest: { x0_0: [{ options: [] }], x0_1: [{ options: [] }] },
          });
        await (service as any).getWordRarity('i', 't', 'en', 'pantry', 'p');
        expect(Object.keys(setMany.mock.calls[0][0])).toHaveLength(stored);
      },
    );
  });

  describe('degraded flag', () => {
    beforeEach(() => {
      jest.spyOn(service as any, 'getWordRarity').mockResolvedValue(null);
    });
    const run = (early: boolean) =>
      runTrackingDegraded(async () => {
        const opts = options();
        return service.searchHybrid(
          early ? { ...opts, early: service.startEarlyRetrieval(opts) } : opts,
        );
      });

    it('is on when the word rarity lookup throws', async () => {
      jest.restoreAllMocks();
      jest.spyOn(service, 'embedQuery').mockResolvedValue([0.1, 0.2, 0.3, 0.4]);
      jest
        .spyOn(service as any, 'probeWordRarity')
        .mockRejectedValue(new Error('malformed'));
      await expect(run(false)).resolves.toMatchObject({ degraded: true });
    });

    it.each([false, true])(
      'is off for a clean search (early %s)',
      async (early) => {
        await expect(run(early)).resolves.toMatchObject({ degraded: false });
      },
    );

    it.each([false, true])(
      'is on when the embedding fails and keywords answer (early %s)',
      async (early) => {
        jest
          .spyOn(service, 'embedQuery')
          .mockRejectedValue(new Error('embed down'));
        await expect(run(early)).resolves.toMatchObject({ degraded: true });
      },
    );
  });

  describe('each request starts when its own inputs exist', () => {
    const needScores = [
      { code: 'N-FOD-01', tier: 'tier2', score: 1 },
      { code: 'N-HOU-01', tier: 'tier1', score: 1 },
    ];
    const listKinds = () => requests.filter(isList).map(kindOf);
    const flush = async () => {
      for (let i = 0; i < 5; i++) await tick();
    };
    const hitIds = (res: any) => res.search.hits.hits.map((h: any) => h._id);

    it('keyword list starts before the embedding returns', async () => {
      const baseline = await service.searchHybrid(options());

      requests.length = 0;
      let release!: (v: number[]) => void;
      jest.spyOn(service, 'embedQuery').mockReturnValue(
        new Promise<number[]>((resolve) => {
          release = resolve;
        }),
      );
      const pending = service.searchHybrid(options());
      await flush();

      expect(listKinds()).toEqual(['keyword']);
      const keyword = requests.find(isList);
      expect(keyword.query.bool.minimum_should_match).toBe(1);
      expect(keyword.query.bool.should.length).toBeGreaterThan(0);

      release([0.1, 0.2, 0.3, 0.4]);
      const res = await pending;
      expect(res).toEqual(baseline);
      expect(hitIds(res)).toEqual(hitIds(baseline));
    });

    it('vector list and taxonomy lookup start before word rarity returns', async () => {
      let release!: () => void;
      rarityGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await build();
      const early = service.startEarlyRetrieval(options());
      await flush();

      expect(listKinds().sort()).toEqual(['taxonomy', 'vector']);
      expect(requests.some((r) => r.index === 'hybrid_taxonomies')).toBe(true);
      expect(listKinds()).not.toContain('keyword');

      release();
      await early.stage;
      expect(listKinds().sort()).toEqual(['keyword', 'taxonomy', 'vector']);
    });

    it('taxonomy list starts before classify, and searchHybrid sends only the need list', async () => {
      enabled = 'true';
      await build();
      const opts = options();
      const searchHybrid = jest.spyOn(service, 'searchHybrid');
      const early = service.startEarlyRetrieval(opts);
      await flush();

      expect(searchHybrid).not.toHaveBeenCalled();
      expect(listKinds().sort()).toEqual(['keyword', 'taxonomy', 'vector']);
      const tax = requests.find((r) => isList(r) && kindOf(r) === 'taxonomy');
      expect(tax.query.script_score.query.bool.should.length).toBeGreaterThan(
        0,
      );

      const before = requests.length;
      await service.searchHybrid({ ...opts, needScores, early });
      const after = requests.slice(before).filter(isList).map(kindOf);
      expect(after).toEqual(['need']);
    });

    describe('embedding fails after a speculative keyword list', () => {
      let unhandled: unknown[];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      beforeEach(() => {
        unhandled = [];
        process.on('unhandledRejection', onUnhandled);
        jest
          .spyOn(service, 'embedQuery')
          .mockRejectedValue(new Error('embed down'));
      });
      afterEach(() => process.off('unhandledRejection', onUnhandled));

      it('fuses the keyword list alone (the vector list failed)', async () => {
        const res = await service.searchHybrid(options());
        await flush();

        expect(listKinds()).toEqual(['keyword']);
        expect(requests.some((r) => r.index === 'hybrid_taxonomies')).toBe(
          false,
        );
        expect(requests.some((r) => r.query?.pinned)).toBe(true);
        expect(hitIds(res)).toEqual(['doc-1']);
        expect(unhandled).toEqual([]);
      });

      it('a rejected speculative keyword list is no unhandled rejection', async () => {
        mode = 'reject-keyword';
        const res = await service.searchHybrid(options());
        await flush();

        expect(hitIds(res)).toEqual(['doc-1']);
        expect(unhandled).toEqual([]);
      });
    });

    it('same lists, same order: keyword, vector, taxonomy, need', async () => {
      enabled = 'true';
      await build();
      const expected = reciprocalRankFusionScored(
        [KEYWORD, VECTOR, TAXONOMY, NEED],
        60,
        [1, 1, 1, 1],
      ).map((e) => e.id);
      const fusedIds = () =>
        requests.find((r) => r.query?.pinned)?.query.pinned.ids;
      const opts = options({ needScores });
      await service.searchHybrid(opts);
      expect(fusedIds()).toEqual(expected);

      requests.length = 0;
      const early = service.startEarlyRetrieval(opts);
      await service.searchHybrid({ ...opts, early });
      expect(fusedIds()).toEqual(expected);
    });
  });

  describe('failures', () => {
    let unhandled: unknown[];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    beforeEach(() => {
      unhandled = [];
      process.on('unhandledRejection', onUnhandled);
    });
    afterEach(() => process.off('unhandledRejection', onUnhandled));

    it('a rejected early stage is no unhandled rejection and reaches searchHybrid', async () => {
      facetsImpl = () => Promise.reject(new Error('redis down'));
      const opts = options();
      const early = service.startEarlyRetrieval(opts);
      await tick();
      await tick();
      expect(unhandled).toEqual([]);

      await expect(service.searchHybrid({ ...opts, early })).rejects.toThrow(
        'redis down',
      );
      // Same as today without the handle.
      await expect(service.searchHybrid(opts)).rejects.toThrow('redis down');
    });

    it('a rejected early stage that nobody consumes is no unhandled rejection', async () => {
      facetsImpl = () => Promise.reject(new Error('redis down'));
      service.startEarlyRetrieval(options());
      await tick();
      await tick();
      expect(unhandled).toEqual([]);
    });

    it('a failed vector list falls back to the summed ranking, as without the handle', async () => {
      mode = 'reject-vector';
      const without = await service.searchHybrid(options());
      const requestsWithout = requests.map((r) => JSON.stringify(r)).sort();

      requests.length = 0;
      const opts = options();
      const early = service.startEarlyRetrieval(opts);
      const withEarly = await service.searchHybrid({ ...opts, early });
      await tick();

      expect(unhandled).toEqual([]);
      expect(requests.map((r) => JSON.stringify(r)).sort()).toEqual(
        requestsWithout,
      );
      expect(withEarly).toEqual(without);
    });

    it('a query that is too long rejects inside searchHybrid, not at the early start', async () => {
      const opts = options({
        query: { ...baseQuery, query: 'x'.repeat(5000) },
      });
      let early!: ReturnType<typeof service.startEarlyRetrieval>;
      expect(() => (early = service.startEarlyRetrieval(opts))).not.toThrow();
      await expect(service.searchHybrid({ ...opts, early })).rejects.toThrow(
        /at most/,
      );
      expect(unhandled).toEqual([]);
      expect(requests).toHaveLength(0);
    });
  });

  it('v1: no early requests and the same single request as before', async () => {
    const res = await v1Of(service).search(options());
    expect(requests.filter(isList)).toHaveLength(0);
    expect(requests.filter(isStats)).toHaveLength(0);
    expect((res.search.hits.total as { value: number }).value).toBe(1234);
  });

  describe('which embedding server each caller asks (local address set)', () => {
    const realFetch = global.fetch;
    let urls: string[];
    const REMOTE = 'https://embed.example/embeddings';
    const LOCAL = 'http://tei.local/v1/embeddings';

    beforeEach(async () => {
      localUrl = 'http://tei.local/v1';
      await build();
      (service.embedQuery as jest.Mock).mockRestore();
      urls = [];
      global.fetch = jest.fn((url: string) => {
        urls.push(url);
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({ data: [{ embedding: [0.1, 0.2, 0.3, 0.4] }] }),
        });
      }) as any;
    });
    afterEach(() => {
      global.fetch = realFetch;
    });

    const cut = (o: any) => ({
      ...o,
      query: { ...o.query, relevance_cutoff: 'on' },
    });

    it.each<[string, (o: any) => Promise<unknown>]>([
      ['search', (o) => v1Of(service).search(o)],
      ['search with the cutoff on', (o) => v1Of(service).search(cut(o))],
      ['pins that read scores', (o) => v1Of(service).buildPinsRequest(cut(o))],
    ])('v1 %s asks the remote only', async (_name, call) => {
      await call(options());
      expect(urls).toEqual([REMOTE]);
    });

    it.each<[string, (o: any) => Promise<unknown>]>([
      ['search', (o) => service.searchHybrid(o)],
      ['search with the cutoff on', (o) => service.searchHybrid(cut(o))],
      [
        'search with the early handle',
        (o) =>
          service.searchHybrid({ ...o, early: service.startEarlyRetrieval(o) }),
      ],
      ['pins with text', (o) => service.buildPinsRequest(o)],
    ])('v2 %s asks both', async (_name, call) => {
      await call(options());
      expect(urls.sort()).toEqual([LOCAL, REMOTE].sort());
    });

    it('v1 pins without the cutoff and the v1 count ask neither', async () => {
      await v1Of(service).buildPinsRequest(options());
      await service.getDocumentsCount(headers, 'food shelf', ['BH-1800']);
      expect(urls).toEqual([]);
    });
  });

  describe('need tab calls (memberNeeds, memberStrong)', () => {
    const needScores = [{ code: 'N-01', tier: 'tier1', score: 1 }];
    const tab = (extra: Record<string, unknown> = {}) =>
      options({
        needScores,
        selectedNeeds: ['N-01'],
        memberNeeds: [['N-01']],
        memberStrong: true,
        ...extra,
      });
    const idsFilter = (values: string[]) => JSON.stringify({ ids: { values } });
    const sentWith = (values: string[]) =>
      requests.filter((r) =>
        JSON.stringify(r.query ?? {}).includes(idsFilter(values)),
      );
    const strongRequests = () => sentWith(['n1']);
    const memberFilter = needMemberFilter(['N-01']);
    const hasMember = (r: any) =>
      JSON.stringify(r.query?.bool?.filter ?? []).includes(
        JSON.stringify(memberFilter),
      );

    beforeEach(async () => {
      enabled = 'true';
      await build();
    });

    it('shared early stage: the lists and the page both see the area filter and only the strong ids', async () => {
      const opts = tab({ query: { ...baseQuery } });
      const early = service.startEarlyRetrieval(opts);
      await service.searchHybrid({ ...opts, early });

      const need = requests.find((r) => isList(r) && kindOf(r) === 'need');
      expect(hasMember(need)).toBe(true);
      expect(strongRequests().length).toBeGreaterThan(0);
      expect(requests.filter(hasMember).length).toBeGreaterThan(1);
    });

    it('not fused (no text, sort by distance with a point): the strong ids still narrow the tab', async () => {
      const opts = tab({
        query: {
          ...baseQuery,
          query: '',
          sort: 'distance',
          coords: [-122.3, 47.6],
        },
      });
      await service.searchHybrid(opts);

      const need = requests.find((r) => isList(r) && kindOf(r) === 'need');
      expect(need).toBeDefined();
      expect(strongRequests().length).toBeGreaterThan(0);
    });

    it('not fused and the need list fails: an empty tab, never the whole area', async () => {
      const opts = tab({
        query: {
          ...baseQuery,
          query: '',
          sort: 'distance',
          coords: [-122.3, 47.6],
        },
      });
      const esSearch = (service as any).elasticsearchService
        .search as jest.Mock;
      const original = esSearch.getMockImplementation()!;
      esSearch.mockImplementation((req: any) =>
        isList(req) && kindOf(req) === 'need'
          ? Promise.reject(new Error('es down'))
          : original(req),
      );
      const result = await service.searchHybrid(opts);
      expect(sentWith([]).length).toBeGreaterThan(0);
      expect(strongRequests()).toHaveLength(0);
      expect(result.needListFailed).toBe(true);
    });

    it('fused and the need list fails: the result says so', async () => {
      const esSearch = (service as any).elasticsearchService
        .search as jest.Mock;
      const original = esSearch.getMockImplementation()!;
      esSearch.mockImplementation((req: any) =>
        isList(req) && kindOf(req) === 'need'
          ? Promise.reject(new Error('es down'))
          : original(req),
      );
      const result = await service.searchHybrid(
        tab({ query: { ...baseQuery } }),
      );
      expect(result.needListFailed).toBe(true);
    });
  });
});
