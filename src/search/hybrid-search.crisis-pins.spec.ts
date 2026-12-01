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
  let abuseOnlyIds: string[];
  let crisisFails: boolean;
  let nineEightEightFails: boolean;
  let nineEightEightIds: string[];
  let lineIds: string[];

  const hitsOf = (ids: string[]) => ({
    hits: { hits: ids.map((id) => ({ _id: id })) },
  });
  const isList = (r: any) =>
    (r._source === false || Array.isArray(r._source)) &&
    r.size === 100 &&
    r.min_score == null;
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
      if (isNineEightEight(req)) {
        if (nineEightEightFails) {
          return Promise.reject(new Error('988 read down'));
        }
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
    abuseOnlyIds = [];
    crisisFails = false;
    nineEightEightFails = false;
    nineEightEightIds = [];
    lineIds = [];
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

  describe('abuse hotlines first in an abuse context (ISS-2890)', () => {
    const abusePins = {
      count: 3,
      preferSelfHarm: false,
      lines: true as const,
    };

    it('lines without preferSelfHarm: the first query filters on the abuse hotline codes and the line ids top up', async () => {
      abuseOnlyIds = ['h1', 'h2'];
      lineIds = ['l1', 'l2'];
      const result = await run({ crisisPins: abusePins });
      const first = crisisRequests()[0];
      expect(JSON.stringify(innerBool(first).filter)).toContain(ABUSE_CODE);
      expect(result.crisisPinned).toEqual(['h1', 'h2', 'l1']);
    });

    it('without lines the old path runs with no abuse filter and no line query', async () => {
      const result = await run({
        crisisPins: { count: 3, preferSelfHarm: false },
      });
      expect(crisisRequests()).toHaveLength(1);
      expect(isAbuseOnly(crisisRequests()[0])).toBe(false);
      expect(requests.filter(isLinesQuery)).toHaveLength(0);
      expect(result.crisisPinned).toEqual(['x1', 'x2', 'x3']);
    });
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

      it('a failed 988 read reports failed pins and keeps the search going', async () => {
        nineEightEightFails = true;
        abuseOnlyIds = ['a1', 'a2', 'a3'];
        const result = await run({ crisisPins: abusePins });
        expect(result.crisisPinned).toBeUndefined();
        expect(result.crisisPinsFailed).toBe(true);
        expect(mainRequest().query.pinned.ids).toEqual(['a', 'b', 'c', 'd']);
      });

      it('a failure after the 988 read drops the half-built chain', async () => {
        nineEightEightIds = ['n1'];
        crisisFails = true;
        const result = await run({ crisisPins: abusePins });
        expect(result.crisisPinned).toBeUndefined();
        expect(result.crisisPinsFailed).toBe(true);
        expect(mainRequest().query.pinned.ids).not.toContain('n1');
      });

      it('sends no 988 query on an abuse read', async () => {
        await run({
          crisisPins: { count: 3, preferSelfHarm: false, lines: true },
        });
        expect(linesRequests().some(isNineEightEight)).toBe(false);
      });
    });

    it('without lines or dropCodes the requests match today', async () => {
      await run({ crisisPins: { count: 3, preferSelfHarm: true } });
      expect(linesRequests()).toHaveLength(0);
      expect(JSON.stringify(requests)).not.toContain(LINE_CODE);
    });
  });
});
