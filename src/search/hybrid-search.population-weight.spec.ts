import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { HybridSearchService } from './hybrid-search.service';
import { TenantConfigService } from '../cms-config/tenant-config.service';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { createMetricsServiceMock } from 'src/metrics/testing/metrics-service.mock';
import { MetricsService } from 'src/metrics/metrics.service';
import * as populationWeight from './internal/population-weight/population-weight';

const headers = {
  'x-tenant-id': 'tenant-a',
  'accept-language': 'en',
} as any;

const taxonomyResponse = {
  hits: {
    hits: [
      {
        _id: 't1',
        _score: 0.8,
        _source: { code: 'YS-5000.5000', name: 'Men' },
      },
      {
        _id: 't2',
        _score: 0.75,
        _source: {
          code: 'BH-1800.8500 * YS-5000.5000',
          name: 'Homeless Shelter * Men',
        },
      },
      {
        _id: 't3',
        _score: 0.7,
        _source: {
          code: 'BH-1800.1500-100',
          name: 'Domestic Violence Shelters',
        },
      },
    ],
  },
};

const mainResponse = {
  took: 5,
  timed_out: false,
  _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
  hits: { total: { value: 1, relation: 'eq' }, hits: [] },
  aggregations: {},
};

describe('HybridSearchService - population weight (ISS-2693)', () => {
  let service: HybridSearchService;
  let requests: any[];
  let switchValue: string | undefined;

  const build = async () => {
    requests = [];
    const esSearch = jest.fn((req: any) => {
      if (req.index === 'hybrid_taxonomies') {
        return Promise.resolve(taxonomyResponse);
      }
      requests.push(req);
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
              if (key === 'V2_POPULATION_WEIGHT_ENABLED') return switchValue;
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
          useValue: { getOrSet: jest.fn((_k: any, f: any) => f()) },
        },
        { provide: MetricsService, useValue: createMetricsServiceMock() },
      ],
    }).compile();
    service = module.get<HybridSearchService>(HybridSearchService);
    jest.spyOn(service, 'embedQuery').mockResolvedValue([0.1, 0.2, 0.3, 0.4]);
  };

  beforeEach(async () => {
    switchValue = 'true';
    await build();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const run = (query: string, rankingVersion?: 'v2') =>
    service.searchHybrid({
      headers,
      query: {
        query,
        page: 1,
        limit: 25,
        filters: {},
        distance: 0,
        taxonomy: [] as string[],
      } as any,
      ...(rankingVersion ? { rankingVersion } : {}),
    } as any);

  const mainRequest = () =>
    requests.find((r) => r.aggs !== undefined && r.query?.function_score);
  const shouldOf = (req: any) => {
    const q = req.query;
    return (q.function_score ? q.function_score.query : q).bool.should;
  };
  // code -> boost for every taxonomy boost clause in the main request
  const taxonomyBoosts = (req: any) => {
    const out: Record<string, number> = {};
    for (const c of shouldOf(req)) {
      const cs = c.nested?.query?.constant_score;
      const t = cs?.filter?.term?.['taxonomies.code'];
      if (t) out[t] = cs.boost;
    }
    return out;
  };

  const MEN = 'YS-5000.5000';
  const HOMELESS_MEN = 'BH-1800.8500 * YS-5000.5000';
  const DV = 'BH-1800.1500-100';

  it('v2 "my boyfriend hits me": no boost for Men codes, DV kept at its position', async () => {
    await run('my boyfriend hits me');
    const v1 = taxonomyBoosts(mainRequest());
    requests = [];
    await run('my boyfriend hits me', 'v2');
    const v2 = taxonomyBoosts(mainRequest());

    expect(Object.keys(v2)).toEqual([DV]);
    expect(v2[DV]).toBeCloseTo(v1[DV]); // position index 2 kept
  });

  it('v1: all three clauses stay', async () => {
    await run('my boyfriend hits me');
    const boosts = taxonomyBoosts(mainRequest());
    expect(Object.keys(boosts).sort()).toEqual([DV, HOMELESS_MEN, MEN].sort());
  });

  // Every Elasticsearch request the search sent, not just the main one: the
  // fused lists, the cutoff probe and the need-boost top-score request each
  // build their own taxonomy clauses.
  const requestsCarrying = (code: string) =>
    requests.filter((r) =>
      JSON.stringify(r).includes(`"taxonomies.code":${JSON.stringify(code)}`),
    );

  it('v2 default (fused) path: no request boosts the Men codes', async () => {
    await run('my boyfriend hits me', 'v2');
    expect(requestsCarrying(DV).length).toBeGreaterThan(0);
    expect(requestsCarrying(MEN)).toEqual([]);
    expect(requestsCarrying(HOMELESS_MEN)).toEqual([]);
  });

  it('v2 with the cutoff and the need boost on: no request boosts the Men codes', async () => {
    (service as any).needBoostEnabled = true;
    await service.searchHybrid({
      headers,
      query: {
        query: 'my boyfriend hits me',
        page: 1,
        limit: 25,
        filters: {},
        distance: 0,
        taxonomy: [] as string[],
        relevance_cutoff: 'on',
      } as any,
      needScores: [{ code: 'N-SAF-01', tier: 'tier2', score: 0.98 }],
      rankingVersion: 'v2',
    } as any);
    expect(requestsCarrying(DV).length).toBeGreaterThan(1);
    expect(requestsCarrying(MEN)).toEqual([]);
    expect(requestsCarrying(HOMELESS_MEN)).toEqual([]);
  });

  it('logs never carry the query text, and name the codes whose boost was removed', async () => {
    const logs: string[] = [];
    const logger = (service as any).logger;
    for (const level of ['log', 'warn', 'debug', 'verbose', 'error']) {
      jest.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
        logs.push(args.map((a) => String(a)).join(' '));
      });
    }
    await run('my boyfriend hits me', 'v2');
    expect(logs.filter((l) => l.includes('boyfriend'))).toEqual([]);
    expect(
      logs.some((l) => l.includes('no group boost') && l.includes(MEN)),
    ).toBe(true);
  });

  it('v2 falls back to the raw codes when the weight throws, and the log omits the query text', async () => {
    jest
      .spyOn(populationWeight, 'applyPopulationWeight')
      .mockImplementation(() => {
        throw new Error('weight boom');
      });
    const logs: string[] = [];
    const logger = (service as any).logger;
    for (const level of ['log', 'warn', 'debug', 'verbose', 'error']) {
      jest.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
        logs.push(args.map((a) => String(a)).join(' '));
      });
    }
    await expect(run('my boyfriend hits me', 'v2')).resolves.toBeDefined();
    expect(taxonomyBoosts(mainRequest())).toHaveProperty([MEN]);
    expect(logs.some((l) => l.includes('weight boom'))).toBe(true);
    expect(logs.filter((l) => l.includes('boyfriend'))).toEqual([]);
  });

  it('v2 "shelter for men": the Men clause is present', async () => {
    await run('shelter for men', 'v2');
    const boosts = taxonomyBoosts(mainRequest());
    expect(boosts).toHaveProperty([MEN]);
    expect(boosts).toHaveProperty([DV]);
  });

  describe('V2_POPULATION_WEIGHT_ENABLED switch', () => {
    it('unset: v2 "my boyfriend hits me" keeps the Men clause, same as v1', async () => {
      switchValue = undefined;
      await build();
      await run('my boyfriend hits me');
      const v1 = taxonomyBoosts(mainRequest());
      requests = [];
      await run('my boyfriend hits me', 'v2');
      const v2 = taxonomyBoosts(mainRequest());
      expect(v2).toHaveProperty([MEN]);
      expect(Object.keys(v2).sort()).toEqual(Object.keys(v1).sort());
    });

    it.each([
      [undefined, false],
      ['false', false],
      ['true', true],
      ['TRUE', true],
      [' true', false],
    ])('value %j: weight applied = %s', async (value, applied) => {
      switchValue = value;
      await build();
      await run('my boyfriend hits me', 'v2');
      const boosts = taxonomyBoosts(mainRequest());
      if (applied) {
        expect(boosts).not.toHaveProperty([MEN]);
      } else {
        expect(boosts).toHaveProperty([MEN]);
      }
    });
  });
});
