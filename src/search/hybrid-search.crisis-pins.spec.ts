import { runTrackingDegraded } from 'src/common/degraded/degraded-scope';
import { Logger } from '@nestjs/common';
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

const privateLabels = {
  crisis_p: 0.9,
  crisis_service: true,
  crisis_probability: 0.8,
  crisis_version: 'c1',
  elig_status: 'ok',
  elig_codes: ['E-AGE-01'],
  elig_version: 'e1',
  sune_needs: ['N-FOD'],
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
        _source: {
          name: 'Shelter',
          facets: {},
          facets_en: {},
          ...privateLabels,
        },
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
  let abuseOnlyIds: string[];
  let crisisFails: boolean;
  let nineEightEightIds: string[];
  let lineIds: string[];
  let metricsMock: ReturnType<typeof createMetricsServiceMock>;
  let poolList: string[];
  let poolFails: boolean;
  let poolCrisisP: Record<string, unknown>;

  const hitsOf = (ids: string[]) => ({
    hits: { hits: ids.map((id) => ({ _id: id })) },
  });
  const isList = (r: any) =>
    (r._source === false || Array.isArray(r._source)) &&
    r.size === 100 &&
    r.min_score == null;
  const isPoolRead = (r: any) =>
    Array.isArray(r._source) &&
    r._source.length === 1 &&
    r._source[0] === 'crisis_p';
  const isPoolList = (r: any) =>
    !isPoolRead(r) && isList(r) && JSON.stringify(r.query).includes('crisis_p');
  const isCrisis = (r: any) =>
    isList(r) && JSON.stringify(r.query).includes('"RP-1500"');
  const LINE_CODE = 'RP-1500.1400-500';
  const isLinesQuery = (r: any) =>
    isList(r) &&
    JSON.stringify(r.query).includes(LINE_CODE) &&
    !JSON.stringify(r.query).includes('"RP-1500"');
  const isNineEightEight = (r: any) =>
    isLinesQuery(r) && JSON.stringify(r.query).includes('988');
  const innerBool = (r: any) =>
    r.query.script_score?.query.bool ?? r.query.bool;
  const hasAbuseMustNot = (r: any) => {
    const bool = r.query.script_score?.query.bool ?? r.query.bool;
    return JSON.stringify(bool.must_not ?? []).includes(ABUSE_CODE);
  };

  const isAbuseOnly = (r: any) =>
    JSON.stringify(innerBool(r).filter ?? []).includes(ABUSE_CODE);

  const build = async () => {
    requests = [];
    const esSearch = jest.fn((req: any) => {
      if (req.index === 'hybrid_taxonomies') {
        return Promise.resolve(taxonomyResponse);
      }
      requests.push(req);
      if (isPoolRead(req)) {
        return Promise.resolve({
          hits: {
            hits: req.query.bool.filter
              .find((f: any) => f.ids)
              .ids.values.map((id: string) => ({
                _id: id,
                _source: { crisis_p: poolCrisisP[id] },
              })),
          },
        });
      }
      if (isPoolList(req)) {
        if (poolFails) return Promise.reject(new Error('pool down'));
        return Promise.resolve(hitsOf(poolList));
      }
      if (isNineEightEight(req)) {
        return Promise.resolve(hitsOf(nineEightEightIds));
      }
      if (isLinesQuery(req)) {
        return Promise.resolve(hitsOf(lineIds));
      }
      if (isCrisis(req)) {
        if (crisisFails) return Promise.reject(new Error('crisis down'));
        if (isAbuseOnly(req)) return Promise.resolve(hitsOf(abuseOnlyIds));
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
              _source: {
                name: id,
                facets: {},
                facets_en: {},
                ...privateLabels,
              },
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
        { provide: MetricsService, useValue: metricsMock },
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
    metricsMock = createMetricsServiceMock();
    fusedList = ['a', 'b', 'c', 'd'];
    plainCrisisIds = ['x1', 'x2', 'x3', 'x4'];
    selfHarmCrisisIds = ['x1', 'x2', 'x3'];
    abuseOnlyIds = [];
    crisisFails = false;
    nineEightEightIds = [];
    lineIds = [];
    poolList = [];
    poolFails = false;
    poolCrisisP = {};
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

  it('a v2 answer carries no crisis_*, elig_* or sune_* key on any hit', async () => {
    const result = await run({
      crisisPins: { count: 3, preferSelfHarm: true },
    });
    const text = JSON.stringify(result);
    expect(text).toContain('"name"');
    for (const name of Object.keys(privateLabels)) {
      expect(text).not.toContain(`"${name}"`);
    }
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

  describe('lines and drop codes (ISS-2890)', () => {
    const linesPins = {
      count: 3,
      preferSelfHarm: true,
      lines: true as const,
    };
    const linesRequests = () => requests.filter(isLinesQuery);

    it('sends the 988 match and the crisis-line scope and pins [988, line, scope]', async () => {
      nineEightEightIds = ['n1'];
      lineIds = ['n1', 'l1'];
      selfHarmCrisisIds = ['x1', 'x2'];
      const result = await run({ crisisPins: linesPins });
      const sent = linesRequests();
      expect(sent.some(isNineEightEight)).toBe(true);
      const nine = sent.find(isNineEightEight);
      expect(JSON.stringify(innerBool(nine).must)).toContain('988');
      expect(JSON.stringify(innerBool(nine).filter)).toContain(LINE_CODE);
      expect(JSON.stringify(innerBool(nine).filter)).toContain(
        'RP-1500.1400-800',
      );
      expect(result.crisisPinned).toEqual(['n1', 'l1', 'x1']);
      expect(mainRequest().query.pinned.ids.slice(0, 3)).toEqual([
        'n1',
        'l1',
        'x1',
      ]);
    });

    it('without a 988 hit the crisis lines fill first', async () => {
      nineEightEightIds = [];
      lineIds = ['l1', 'l2', 'l3', 'l4'];
      const result = await run({ crisisPins: linesPins });
      expect(result.crisisPinned).toEqual(['l1', 'l2', 'l3']);
      expect(crisisRequests()).toHaveLength(0);
    });

    it('excludes the taken ids from the later queries', async () => {
      nineEightEightIds = ['n1'];
      lineIds = ['l1'];
      await run({ crisisPins: linesPins });
      const lines = linesRequests().find((r) => !isNineEightEight(r));
      expect(JSON.stringify(innerBool(lines).must_not)).toContain('n1');
      expect(JSON.stringify(innerBool(crisisRequests()[0]).must_not)).toContain(
        'l1',
      );
    });

    it('dropCodes put one must_not clause on the list requests', async () => {
      await run({
        crisisPins: {
          ...linesPins,
          dropCodes: ['TE-8920', 'LT-3000'],
        },
      });
      const keywordList = requests.find(
        (r) => isList(r) && JSON.stringify(r.query).includes('TE-8920'),
      );
      const filters = JSON.stringify(keywordList.query);
      expect(filters).toContain('"TE-8920."');
      expect(filters).toContain('LT-3000');
      expect(filters).toContain(LINE_CODE);
      expect(filters).toContain('"must_not":[{"bool":{"filter":[{"nested"');
    });

    describe('988 first on a safety read', () => {
      const abusePins = {
        count: 3,
        preferSelfHarm: false,
        lines: true as const,
        nineEightEightFirst: true as const,
      };

      it('pins 988, then abuse hotlines', async () => {
        nineEightEightIds = ['n1'];
        abuseOnlyIds = ['a1', 'a2', 'a3'];
        const result = await run({ crisisPins: abusePins });
        expect(result.crisisPinned).toEqual(['n1', 'a1', 'a2']);
        expect(mainRequest().query.pinned.ids.slice(0, 3)).toEqual([
          'n1',
          'a1',
          'a2',
        ]);
      });

      it('fills from the crisis scope when abuse hotlines run out', async () => {
        nineEightEightIds = ['n1'];
        abuseOnlyIds = ['a1'];
        plainCrisisIds = ['a1', 'x1', 'x2'];
        const result = await run({ crisisPins: abusePins });
        expect(result.crisisPinned).toEqual(['n1', 'a1', 'x1']);
      });

      it('starts with one crisis line without a 988 hit', async () => {
        nineEightEightIds = [];
        lineIds = ['l1', 'l2'];
        abuseOnlyIds = ['a1', 'a2', 'a3'];
        const result = await run({ crisisPins: abusePins });
        expect(result.crisisPinned).toEqual(['l1', 'a1', 'a2']);
      });

      it('sends no 988 query on a safety read without the flag field', async () => {
        await run({
          crisisPins: { count: 3, preferSelfHarm: false, lines: true },
        });
        expect(linesRequests()).toHaveLength(0);
      });
    });

    it('without lines or dropCodes the requests match today', async () => {
      await run({ crisisPins: { count: 3, preferSelfHarm: true } });
      expect(linesRequests()).toHaveLength(0);
      expect(JSON.stringify(requests)).not.toContain(LINE_CODE);
    });
  });

  describe('graded crisis pool', () => {
    const pool = { cutoff: 0.2, grade: 1 };
    const poolPins = { count: 3, preferSelfHarm: true, lines: true as const };
    const poolLists = () => requests.filter(isPoolList);
    const idsFilterIn = (r: any) =>
      JSON.stringify(r.query).includes('"ids":{"values"');

    beforeEach(() => {
      nineEightEightIds = ['n1'];
      lineIds = ['n1', 'l1'];
      selfHarmCrisisIds = ['x1', 'x2', 'x3'];
      poolList = ['n1', 'a', 'b', 'c', 'd'];
      poolCrisisP = { n1: 0.9, a: 0.5, b: 0.9, c: 0.1, d: 0.8 };
    });

    it('pins 988 first, then the top graded pool ids, without repeating 988', async () => {
      const result = await run({ crisisPins: { ...poolPins, pool } });
      expect(result.crisisPinned).toEqual(['n1', 'b', 'd', 'a']);
      expect(mainRequest().query.pinned.ids.slice(0, 4)).toEqual([
        'n1',
        'b',
        'd',
        'a',
      ]);
    });

    it('sends the pool lists with the crisis_p range filter and no relevance-cutoff ids filter', async () => {
      await build();
      jest.spyOn(service as any, 'probeRelevanceCutoff').mockResolvedValue({
        keptIds: ['k1', 'k2'],
        cutoff: {},
      });
      jest.spyOn(service, 'embedQuery').mockResolvedValue([0.1, 0.2, 0.3, 0.4]);
      await run(
        {
          crisisPins: { ...poolPins, pool: { cutoff: 0.3, grade: 1 } },
          fusedCutoff: false,
        },
        { relevance_cutoff: 'on' },
      );
      expect(poolLists().length).toBeGreaterThan(0);
      for (const r of poolLists()) {
        expect(JSON.stringify(r.query)).toContain(
          '"range":{"crisis_p":{"gte":0.3}}',
        );
        expect(idsFilterIn(r)).toBe(false);
      }
      const ordinary = requests.filter(
        (r) => isList(r) && !isPoolList(r) && !isCrisis(r) && !isLinesQuery(r),
      );
      expect(ordinary.some(idsFilterIn)).toBe(true);
    });

    it('falls back to the plain crisis pins when the pool has no hits', async () => {
      const plain = await run({ crisisPins: poolPins });
      poolList = [];
      const result = await run({ crisisPins: { ...poolPins, pool } });
      expect(result.crisisPinned).toEqual(plain.crisisPinned);
      expect(result.crisisPinsFailed).toBeUndefined();
    });

    it('an empty pool logs one warning and counts empty_pool', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      poolList = [];
      await run({ crisisPins: { ...poolPins, pool } });
      const poolWarnings = warn.mock.calls.filter(([m]) =>
        String(m).startsWith('crisis pool empty'),
      );
      expect(poolWarnings).toHaveLength(1);
      expect(metricsMock.recordCrisisPool.mock.calls).toEqual([['empty_pool']]);
      warn.mockRestore();
    });

    it('a graded pool counts graded', async () => {
      await run({ crisisPins: { ...poolPins, pool } });
      expect(metricsMock.recordCrisisPool.mock.calls).toEqual([['graded']]);
    });

    it('falls back to the plain crisis pins and marks the response degraded when a pool list throws', async () => {
      const plain = await run({ crisisPins: poolPins });
      poolFails = true;
      const tracked = await runTrackingDegraded(() =>
        run({ crisisPins: { ...poolPins, pool } }),
      );
      expect(tracked.result.crisisPinned).toEqual(plain.crisisPinned);
      expect(tracked.degraded).toBe(true);
    });

    it('sends the same requests without pool as before', async () => {
      await run({ crisisPins: poolPins });
      expect(poolLists()).toHaveLength(0);
      expect(requests.some(isPoolRead)).toBe(false);
      expect(JSON.stringify(requests)).not.toContain('"range":{"crisis_p"');
    });
  });
});
