import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import {
  HybridSearchService,
  needBoostGateOf,
  needTagMultiplier,
  nameLiftNeedsOf,
  serviceKeepsNameLift,
} from './hybrid-search.service';
import { CUTOFFS } from 'src/v2/rules/config';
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
        _source: { name: 'Shelter', facets: {}, facets_en: {} },
      },
    ],
  },
  aggregations: {},
};

// Start values from the service; the tests restate them so a change is visible.
const FRACTION = 0.1;
const TIER1_FACTOR = 0.5;
const TOP_SCORE = 200;

type Needs = { code: string; tier: 'tier1' | 'tier2'; score: number }[];

describe('HybridSearchService — need boost (ISS-2745)', () => {
  let service: HybridSearchService;
  let requests: any[];
  let headMode: 'hit' | 'empty' | 'throw';
  let enabled: string | undefined;

  const build = async () => {
    requests = [];
    const esSearch = jest.fn((req: any) => {
      if (req.index === 'hybrid_taxonomies') {
        return Promise.resolve(taxonomyResponse);
      }
      // Every judge fails, so the summed score with the need boost ranks.
      if (req.size === 100) return Promise.reject(new Error('lists off'));
      requests.push(req);

      // cutoff probe: head (size 21), count, survivors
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
        if (headMode === 'throw') return Promise.reject(new Error('es down'));
        if (headMode === 'empty')
          return Promise.resolve({ hits: { hits: [] } });
        return Promise.resolve({
          hits: { hits: [{ _id: 'top', _score: TOP_SCORE }] },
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
            // No per-tenant hybrid alias: searches read the shared name.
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
              return undefined;
            }),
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

  const isNeedHead = (r: any) => r._source === false && r.size === 1;
  const headCalls = () => requests.filter(isNeedHead);
  const mainRequest = () =>
    requests.find((r) => r._source !== false && r.size === 25);
  const shouldOf = (req: any) => {
    const q = req.query;
    return (q.function_score ? q.function_score.query : q).bool.should;
  };
  const rankFeatures = (req: any) =>
    shouldOf(req).filter((c: any) => c.rank_feature);

  const run = async (
    needScores?: Needs,
    queryOverrides: Record<string, unknown> = {},
  ) => {
    const res: any = await service.searchHybrid({
      headers,
      query: { ...baseQuery, ...queryOverrides },
      needScores,
    });
    return res;
  };

  const tier2Fod: Needs = [{ code: 'N-FOD-01', tier: 'tier2', score: 0.98 }];

  beforeEach(async () => {
    enabled = 'true';
    headMode = 'hit';
    await build();
  });

  it('0. unset means on; only false (any case, no spaces) turns it off', async () => {
    enabled = undefined;
    await build();
    await run(tier2Fod);
    expect(headCalls().length).toBeGreaterThan(0);

    for (const value of ['false', 'FALSE', '0', 'off']) {
      enabled = value;
      await build();
      await run(tier2Fod);
      // Only `false` in any case turns it off.
      expect(headCalls().length > 0).toBe(value.toLowerCase() !== 'false');
    }
  });

  it('1. switch off (NEED_BOOST_ENABLED=false): no head call and the request ignores needScores', async () => {
    enabled = 'false';
    await build();
    await run();
    const without = mainRequest();

    await build();
    await run(tier2Fod);

    expect(headCalls()).toHaveLength(0);
    expect(mainRequest()).toEqual(without);
  });

  // ADR 0039 Decision 79: the boost is on unless NEED_BOOST_ENABLED is `false`.
  it.each([[undefined], [''], ['true'], ['TRUE']])(
    '1b. NEED_BOOST_ENABLED=%p: the boost is on (default on)',
    async (value) => {
      enabled = 'false';
      await build();
      await run(tier2Fod);
      const off = mainRequest();

      enabled = value;
      await build();
      await run(tier2Fod);

      expect(headCalls().length).toBeGreaterThan(0);
      expect(mainRequest()).not.toEqual(off);
    },
  );

  it('2. switch on, no needScores: no head call, request unchanged', async () => {
    enabled = 'false';
    await build();
    await run();
    const baseline = mainRequest();

    enabled = 'true';
    await build();
    await run();

    expect(headCalls()).toHaveLength(0);
    expect(mainRequest()).toEqual(baseline);
  });

  it('3. only sub-gate scores and N-X: no head call, request unchanged', async () => {
    await run();
    const baseline = mainRequest();

    await build();
    await run([
      { code: 'N-FOD-01', tier: 'tier2', score: 0.96 },
      { code: 'N-X', tier: 'other', score: 0.99 },
      { code: 'N-X', tier: 'tier2', score: 0.99 },
    ] as any);

    expect(headCalls()).toHaveLength(0);
    expect(mainRequest()).toEqual(baseline);
  });

  it('4. active tier2 need: one head call and a rank_feature clause', async () => {
    await run(tier2Fod);

    const heads = headCalls();
    expect(heads).toHaveLength(1);
    expect(heads[0].size).toBe(1);
    expect(heads[0]._source).toBe(false);
    expect(heads[0].track_total_hits).toBe(false);
    expect(heads[0].sort).toEqual(['_score']);
    expect(JSON.stringify(heads[0])).not.toContain('rank_feature');

    const clauses = rankFeatures(mainRequest());
    expect(clauses).toHaveLength(1);
    expect(clauses[0].rank_feature.field).toBe('sune_need_weights.N-FOD-01');
    expect(clauses[0].rank_feature.linear).toEqual({});
    expect(clauses[0].rank_feature.boost).toBeCloseTo(
      FRACTION * TOP_SCORE * 0.98,
      6,
    );
  });

  it('5. tier1 need uses the smaller factor', async () => {
    await run([
      { code: 'N-FOD', tier: 'tier1', score: 0.99 },
      { code: 'N-FOD-01', tier: 'tier2', score: 0.98 },
    ]);

    const byField = Object.fromEntries(
      rankFeatures(mainRequest()).map((c: any) => [
        c.rank_feature.field,
        c.rank_feature.boost,
      ]),
    );
    expect(byField['sune_need_weights.N-FOD']).toBeCloseTo(
      FRACTION * TOP_SCORE * 0.99 * TIER1_FACTOR,
      6,
    );
    expect(byField['sune_need_weights.N-FOD-01']).toBeCloseTo(
      FRACTION * TOP_SCORE * 0.98,
      6,
    );
  });

  it.each(['empty', 'throw'] as const)(
    '6. head call %s: no rank_feature clause and results still return',
    async (mode) => {
      headMode = mode;
      const response: any = await run(tier2Fod);

      expect(headCalls()).toHaveLength(1);
      expect(rankFeatures(mainRequest())).toHaveLength(0);
      expect(response.search.hits.total.value).toBe(1234);
    },
  );

  it('7. head query equals the main query minus the rank_feature clauses', async () => {
    await run(tier2Fod, {
      relevance_cutoff: 'on',
      coords: [-93.1, 44.9],
      distance: 25,
    });

    const main = JSON.parse(JSON.stringify(mainRequest()));
    const fs = main.query.function_score;
    fs.query.bool.should = fs.query.bool.should.filter(
      (c: any) => !c.rank_feature,
    );

    const head = headCalls()[0];
    expect(head.query).toEqual(main.query);
    expect(head.index).toBe(mainRequest().index);
    expect(head.preference).toBe(mainRequest().preference);
    expect(JSON.stringify(head.query)).toContain('gauss');
  });

  it('8. pins with no text: no head call', async () => {
    await service.buildPinsRequest({
      headers,
      query: { ...baseQuery, query: '' },
      needScores: tier2Fod,
    } as any);

    expect(headCalls()).toHaveLength(0);
  });
  // A change to this gate changes the ranking for every caller: it is the
  // shared CUTOFFS.needs.use (one owner, chosen in PR #283). Update this test
  // only on purpose.
  it('the Tier 2 need boost gate is 0.97 (a need at 0.97 boosts, at 0.969 does not)', async () => {
    await run([{ code: 'N-FOD-01', tier: 'tier2', score: 0.969 }]);
    expect(headCalls()).toHaveLength(0);

    await build();
    await run([{ code: 'N-FOD-01', tier: 'tier2', score: 0.97 }]);
    expect(headCalls()).toHaveLength(1);
  });

  describe('need gates follow the rules engine (ISS-2891)', () => {
    it('a tier1 need at 0.85 adds a rank_feature clause', async () => {
      await run([{ code: 'N-FOD', tier: 'tier1', score: 0.85 }]);
      expect(headCalls()).toHaveLength(1);
      expect(
        rankFeatures(mainRequest()).map((c: any) => c.rank_feature.field),
      ).toEqual(['sune_need_weights.N-FOD']);
    });

    it('a tier1 need at 0.79 adds none', async () => {
      await run([{ code: 'N-FOD', tier: 'tier1', score: 0.79 }]);
      expect(headCalls()).toHaveLength(0);
    });

    it('a tier1 need at exactly 0.8 adds a clause', async () => {
      await run([{ code: 'N-FOD', tier: 'tier1', score: 0.8 }]);
      expect(headCalls()).toHaveLength(1);
    });

    it('a tier2 need at 0.96 adds none and at 0.97 adds one', async () => {
      await run([{ code: 'N-FOD-01', tier: 'tier2', score: 0.96 }]);
      expect(headCalls()).toHaveLength(0);
      await build();
      await run([{ code: 'N-FOD-01', tier: 'tier2', score: 0.97 }]);
      expect(headCalls()).toHaveLength(1);
    });
  });

  describe('needBoostGateOf', () => {
    it('is the tier 1 gate for tier1 and the tier 2 gate for tier2', () => {
      expect(needBoostGateOf('tier1')).toBe(CUTOFFS.needs.tier1Use);
      expect(needBoostGateOf('tier2')).toBe(CUTOFFS.needs.use);
    });
  });

  describe('name lift need rule', () => {
    const t2 = [{ code: 'N-HOU-04', tier: 'tier2' as const, score: 1 }];
    it('a service with the clear need keeps its lift', () => {
      expect(
        serviceKeepsNameLift({ 'N-HOU-04': 0.9 }, nameLiftNeedsOf(t2)),
      ).toBe(true);
    });
    it('a service with the tier-1 parent of the clear need keeps its lift (solid ground housing)', () => {
      expect(serviceKeepsNameLift({ 'N-HOU': 0.91 }, nameLiftNeedsOf(t2))).toBe(
        true,
      );
    });
    it('a service with no need tags keeps its lift (desc food)', () => {
      expect(serviceKeepsNameLift(undefined, nameLiftNeedsOf(t2))).toBe(true);
      expect(serviceKeepsNameLift({}, nameLiftNeedsOf(t2))).toBe(true);
    });
    it('a service tagged only with another need loses its lift', () => {
      expect(
        serviceKeepsNameLift({ 'N-LEG-02': 0.9 }, nameLiftNeedsOf(t2)),
      ).toBe(false);
    });
  });

  describe('needTagMultiplier', () => {
    const need = (code: string, tier: 'tier1' | 'tier2' = 'tier2') => ({
      code,
      tier,
      score: 1,
    });
    const src = (w: Record<string, unknown>) => ({ sune_need_weights: w });

    it('a pick counts 4 and a guess counts its score, relative to the need list weight', () => {
      const source = src({ A: 0.95 });
      const guess = { code: 'A', tier: 'tier2' as const, score: 0.5 };
      const pick = {
        code: 'B',
        tier: 'tier2' as const,
        score: 1,
        picked: true,
      };
      expect(needTagMultiplier(source, [guess])).toBe(0.5);
      expect(needTagMultiplier(source, [guess, pick])).toBe(0.125);
      expect(needTagMultiplier(src({ B: 0.95 }), [guess, pick])).toBe(1);
    });

    it('bands at 0.70 and 0.90', () => {
      const m = (w: unknown) => needTagMultiplier(src({ A: w }), [need('A')]);
      expect(m(0.95)).toBe(1);
      expect(m(0.9)).toBe(1);
      expect(m(0.8999)).toBe(1);
      expect(m(0.7)).toBe(1);
      expect(m(0.6999)).toBe(0);
      expect(m(0)).toBe(0);
    });

    it('a missing or non-number weight is out', () => {
      expect(needTagMultiplier(undefined, [need('A')])).toBe(0);
      expect(needTagMultiplier(src({}), [need('A')])).toBe(0);
      expect(needTagMultiplier(src({ A: '0.95' }), [need('A')])).toBe(0);
      expect(needTagMultiplier(src({ A: null }), [need('A')])).toBe(0);
    });

    it('tier1 terms use the same bands', () => {
      expect(needTagMultiplier(src({ B: 0.8 }), [need('B', 'tier1')])).toBe(1);
    });

    it('an urgency term is 1 for a weight above 0, else 0', () => {
      const u = { code: 'U-1', tier: 'urgency' as const, score: 1 };
      expect(
        needTagMultiplier({ sune_urgency_weights: { 'U-1': 0.05 } }, [u]),
      ).toBe(1);
      expect(
        needTagMultiplier({ sune_urgency_weights: { 'U-1': 0 } }, [u]),
      ).toBe(0);
      expect(needTagMultiplier({}, [u])).toBe(0);
    });

    it('takes the max over terms', () => {
      const u = { code: 'U-1', tier: 'urgency' as const, score: 1 };
      expect(
        needTagMultiplier(
          { sune_need_weights: { A: 0.8, B: 0.3 }, sune_urgency_weights: {} },
          [need('A'), need('B'), u],
        ),
      ).toBe(1);
      expect(
        needTagMultiplier(
          {
            sune_need_weights: { A: 0.8 },
            sune_urgency_weights: { 'U-1': 0.5 },
          },
          [need('A'), u],
        ),
      ).toBe(1);
    });

    it('no terms is 0', () => {
      expect(needTagMultiplier(src({ A: 0.95 }), [])).toBe(0);
    });
  });
});
