import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { HybridSearchService } from './hybrid-search.service';
import { shouldRecordFixture } from './testing/should-record-fixture';
import * as degradedScope from 'src/common/degraded/degraded-scope';
import { HYBRID_SORT_FIELDS } from './search-utils.service';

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
        // A pinned query sorts by its ~1.7e38 score (ISS-2766).
        sort: [1.7e38, 7],
        _source: { name: 'Shelter', facets: {}, facets_en: {} },
      },
    ],
  },
  aggregations: {},
};

type NeedHit = {
  id: string;
  score?: number;
  source?: Record<string, unknown>;
};

type Mode =
  | 'ok'
  | 'reject-vector'
  | 'partial-vector'
  | 'reject-all'
  | 'reject-proximity'
  | 'empty-lists'
  | 'long-lists';

// Lists as Elasticsearch would return them. Hand-worked RRF (k = 60):
//   b = 1/62 + 1/61 = 0.032522
//   a = 1/61 + 1/63 = 0.032266
//   c = 1/63 + 1/61 = 0.032266 (ties a; a's best rank is in an earlier list)
//   d = 1/62        = 0.016129
const KEYWORD = ['a', 'b', 'c'];
const VECTOR = ['b', 'd', 'a'];
const TAXONOMY = ['c'];
const FUSED = ['b', 'a', 'c', 'd'];
const NEED_WEIGHTS = { 'N-FOD-01': 0.95, 'N-HOU-01': 0.95 };
const NEED_HITS: NeedHit[] = [
  { id: 'n1', source: { sune_need_weights: NEED_WEIGHTS } },
];

describe('HybridSearchService — rank fusion (ISS-2766)', () => {
  let service: HybridSearchService;
  let requests: any[];
  let mode: Mode;
  let fusedCutoffFlag = false;
  let narrowKeeps: string[] = [];
  let narrowFails = false;
  let facetFails = false;
  let enabled: string | undefined;
  let fusionHybrid: string | undefined;
  let proximityMeters: Record<string, number | string> | undefined;
  let taxonomyGate: Promise<void> | undefined;
  let searchConfig: Record<string, unknown>;
  let overrides: {
    keyword?: string[];
    vector?: string[];
    taxonomy?: string[];
    need?: NeedHit[];
    keywordSource?: Record<string, Record<string, unknown>>;
  };
  let eligibilityDocs: Record<string, Record<string, unknown>>;
  let eligibilityFails: boolean;

  // The first hit of the keyword list scores 12.5, of the vector list 0.61
  // (the weak-match judges, ISS-2796).
  const hitsOf = (ids: string[], top?: number) => ({
    hits: {
      hits: ids.map((id, i) => ({
        _id: id,
        ...(i === 0 && top !== undefined && { _score: top }),
      })),
    },
  });
  const isEligibilityRead = (r: any) =>
    Array.isArray(r._source) && r._source.includes('elig_restrictions');
  const isNarrow = (r: any) =>
    r._source === false &&
    r.track_total_hits === false &&
    r.size !== 100 &&
    r.query?.bool?.filter?.some?.((f: any) => f.ids);
  const isProximity = (r: any) =>
    r._source === false &&
    Array.isArray(r.sort) &&
    !r.query?.bool?.should &&
    r.query?.bool?.filter?.some?.((f: any) => f.ids);
  const isList = (r: any) =>
    (r._source === false ||
      Array.isArray(r._source?.includes) ||
      (Array.isArray(r._source) && r._source.includes('organization.name'))) &&
    r.size === 100 &&
    !Array.isArray(r.sort);
  // The filter of the main page request, whatever the sort made of the query.
  const mainFilterOf = (r: any) =>
    r.query.pinned ? r.query.pinned.organic.bool.filter : r.query.bool.filter;
  const kindOf = (r: any) =>
    r.query.script_score
      ? r.query.script_score.query.bool.should
        ? 'taxonomy'
        : 'vector'
      : r.query.bool.should?.[0]?.rank_feature
        ? 'need'
        : 'keyword';
  const filterOf = (r: any) =>
    r.query.script_score
      ? r.query.script_score.query.bool.filter
      : r.query.bool.filter;

  const build = async () => {
    requests = [];
    const esSearch = jest.fn((req: any) => {
      if (req.index === 'hybrid_taxonomies') {
        return taxonomyGate
          ? taxonomyGate.then(() => taxonomyResponse)
          : Promise.resolve(taxonomyResponse);
      }
      requests.push(req);

      if (isEligibilityRead(req)) {
        if (eligibilityFails) return Promise.reject(new Error('es down'));
        return Promise.resolve({
          hits: {
            hits: req.query.ids.values
              .filter((id: string) => eligibilityDocs[id])
              .map((id: string) => ({ _id: id, _source: eligibilityDocs[id] })),
          },
        });
      }
      if (isProximity(req)) {
        if (mode === 'reject-proximity') {
          return Promise.reject(new Error('proximity down'));
        }
        // Nearest first: the reverse of the pool order, d, c, a, b for FUSED.
        const pool: string[] = req.query.bool.filter.find((f: any) => f.ids).ids
          .values;
        return Promise.resolve({
          hits: {
            hits: [...pool].reverse().map((id, i) => ({
              _id: id,
              sort: [proximityMeters?.[id] ?? 1000 * (i + 1)],
            })),
          },
        });
      }
      if (isNarrow(req)) {
        if (narrowFails) return Promise.reject(new Error('es down'));
        return Promise.resolve({
          hits: { hits: narrowKeeps.map((id) => ({ _id: id })) },
        });
      }
      if (facetFails && req.size === 0 && req.aggs?.scope_focus_population) {
        return Promise.reject(new Error('es down'));
      }
      if (isList(req)) {
        const kind = kindOf(req);
        if (mode === 'reject-all') {
          return Promise.reject(new Error('es down'));
        }
        if (kind === 'vector' && mode === 'reject-vector') {
          return Promise.reject(new Error('es down'));
        }
        if (kind === 'vector' && mode === 'partial-vector') {
          return Promise.resolve({ ...hitsOf(VECTOR, 0.1), timed_out: true });
        }
        if (mode === 'long-lists' && kind !== 'taxonomy') {
          const prefix = kind === 'keyword' ? 'k' : 'v';
          return Promise.resolve(
            hitsOf(
              Array.from({ length: 100 }, (_, i) => `${prefix}${i}`),
              kind === 'keyword' ? 12.5 : 0.61,
            ),
          );
        }
        if (
          mode === 'empty-lists' &&
          (kind === 'keyword' || kind === 'vector')
        ) {
          return Promise.resolve(hitsOf([]));
        }
        if (kind === 'need') {
          return Promise.resolve({
            hits: {
              hits: (overrides.need ?? NEED_HITS).map((h) => ({
                _id: h.id,
                ...(h.score !== undefined && { _score: h.score }),
                ...(h.source && { _source: h.source }),
              })),
            },
          });
        }
        if (kind === 'keyword' && overrides.keywordSource) {
          const base = hitsOf(overrides.keyword ?? KEYWORD, 12.5);
          return Promise.resolve({
            hits: {
              hits: base.hits.hits.map((h) => ({
                ...h,
                _source: overrides.keywordSource![h._id] ?? {},
              })),
            },
          });
        }
        return Promise.resolve(
          kind === 'keyword'
            ? hitsOf(overrides.keyword ?? KEYWORD, 12.5)
            : kind === 'vector'
              ? hitsOf(overrides.vector ?? VECTOR, 0.61)
              : hitsOf(overrides.taxonomy ?? TAXONOMY),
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
      // The main page request: the total is the kept count (ids filter).
      const idsFilter = (
        req.query?.pinned
          ? req.query.pinned.organic.bool?.filter
          : req.query?.bool?.filter
      )?.find?.((f: any) => f.ids);
      if (idsFilter && req.size > 0 && req.track_total_hits === true) {
        return Promise.resolve({
          ...mainResponse,
          hits: {
            ...mainResponse.hits,
            total: { value: idsFilter.ids.values.length, relation: 'eq' },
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
            count: jest.fn((req: any) =>
              req?.query?.term?.elig_status
                ? Promise.resolve({
                    count: Object.values(eligibilityDocs).filter(
                      (d) => d.elig_status === 'labelled',
                    ).length,
                  })
                : undefined,
            ),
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
              if (key === 'V2_FUSION_HYBRID') return fusionHybrid;
              return undefined;
            }),
          },
        },
        {
          provide: TenantConfigService,
          useValue: {
            getFacets: jest.fn().mockResolvedValue([]),
            getSearchConfig: jest.fn(() => Promise.resolve(searchConfig)),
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
    const stage = (service as any).runClassifyIndependentStage.bind(service);
    jest
      .spyOn(service as any, 'runClassifyIndependentStage')
      .mockImplementation((o: any, r: any) =>
        stage({ ...o, fusedCutoff: fusedCutoffFlag }, r),
      );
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

  const lists = () => requests.filter(isList);
  const mainRequest = () =>
    requests.find((r) => r.size === 25 && r.min_score == null);
  const run = (
    queryOverrides: Record<string, unknown> = {},
    extra: Record<string, unknown> = {},
  ): Promise<any> =>
    service.searchHybrid({
      headers,
      query: { ...baseQuery, ...queryOverrides },
      rankingVersion: 'v2',
      ...extra,
    } as any);

  beforeEach(async () => {
    mode = 'ok';
    fusedCutoffFlag = false;
    narrowKeeps = [];
    narrowFails = false;
    facetFails = false;
    overrides = {};
    eligibilityDocs = {};
    eligibilityFails = false;
    enabled = 'false';
    fusionHybrid = 'false';
    proximityMeters = undefined;
    taxonomyGate = undefined;
    searchConfig = {};
    await build();
  });

  it('1. v1: no list requests and no pinned query', async () => {
    await run({}, { rankingVersion: undefined });

    expect(lists()).toHaveLength(0);
    expect(mainRequest().query.pinned).toBeUndefined();
  });

  it('2. v2, no coords, relevance: three lists fused through pinned', async () => {
    const response = await run();

    const sent = lists();
    expect(sent).toHaveLength(3);
    expect(sent.map(kindOf).sort()).toEqual(['keyword', 'taxonomy', 'vector']);

    const main = mainRequest();
    const organic = main.query.pinned.organic;
    const mainFilter = organic.bool.filter;
    for (const req of sent) {
      expect(req.size).toBe(100);
      expect(req._source).toBe(false);
      const filter = filterOf(req);
      // The main request adds the kept ids to the filters the lists use.
      expect(mainFilter).toEqual([...filter, { ids: { values: FUSED } }]);
    }

    expect(main.query.pinned.ids).toEqual(FUSED);

    // Regression (live check 2026-11-16): taxonomy ties break by cosine.
    const tax = sent.find((r: any) => kindOf(r) === 'taxonomy');
    expect(tax.query.script_score.query.bool.minimum_should_match).toBe(1);
    expect(tax.query.script_score.script.source).toMatch(
      /^_score \+ 0\.001 \* Math\.max\(0, cosineSimilarity\(params\.qv, 'embedding'\)\)$/,
    );
    expect(tax.query.script_score.script.params.qv).toBeDefined();
    expect(Object.keys(organic)).toEqual(['bool']);
    expect(main.size).toBe(25);
    expect(main.track_total_hits).toBe(true);

    expect(response.search.hits.hits.every((h: any) => h._score === null)).toBe(
      true,
    );
    expect(response.search.hits.max_score).toBeNull();
    expect(response.search.hits.total.value).toBe(FUSED.length);
  });

  // `_score` is nulled on a fused search because the pinned score means
  // nothing to a caller; `sort` carries the same number, and fast-path pages
  // return none, so pages of one search differed (David, PR #279 review).
  it('2b. fused hits carry no sort; v1 hits keep theirs', async () => {
    const fused: any = await run({});
    expect(mainRequest().query.pinned).toBeDefined();
    expect(fused.search.hits.hits[0]._score).toBeNull();
    expect(fused.search.hits.hits[0]).not.toHaveProperty('sort');

    await build();
    const v1: any = await run({}, { rankingVersion: undefined });
    expect(v1.search.hits.hits[0].sort).toEqual([1.7e38, 7]);
  });

  const COORDS_Q = { coords: [-93.1, 44.9], distance: 25 };
  const proximityRequests = () => requests.filter(isProximity);

  it('T1h. fusion hybrid: a far top result drops below a near one of close relevance', async () => {
    fusionHybrid = 'true';
    proximityMeters = { b: 80_000, a: 1_609, c: 3_218, d: 4_827 };
    await build();
    await run({ ...COORDS_Q, sort: 'relevance' });
    expect(proximityRequests()).toHaveLength(1);
    const hybrid = mainRequest().query.pinned.ids;
    expect([...hybrid].sort()).toEqual([...FUSED].sort());
    expect(hybrid.indexOf('b')).toBeGreaterThan(hybrid.indexOf('a'));
  });

  it('T1n. fusion hybrid: a search without coords orders the same with the flag on and off', async () => {
    await run({ sort: 'relevance' });
    const off = mainRequest().query.pinned.ids;
    fusionHybrid = 'true';
    await build();
    await run({ sort: 'relevance' });
    expect(proximityRequests()).toHaveLength(0);
    expect(mainRequest().query.pinned.ids).toEqual(off);
  });

  it('T1. v2 text + coords + sort relevance: fusion runs, a proximity list is sent, the main request has the ids filter', async () => {
    const response = await run({ ...COORDS_Q, sort: 'relevance' });

    expect(lists()).toHaveLength(3);
    expect(proximityRequests()).toHaveLength(1);
    const prox = proximityRequests()[0];
    // The pool is the kept set; the filters are the list filters.
    expect(prox.query.bool.filter).toContainEqual({ ids: { values: FUSED } });
    expect(prox.size).toBe(FUSED.length);
    const main = mainRequest();
    expect(main.query.pinned.ids).toEqual(['b', 'c', 'a', 'd']);
    expect(mainFilterOf(main)).toContainEqual({
      ids: { values: expect.any(Array) },
    });
    // Membership never changes: the same ids as the relevance fusion.
    expect([...main.query.pinned.ids].sort()).toEqual([...FUSED].sort());
    expect(
      mainFilterOf(main)
        .find((f: any) => f.ids)
        .ids.values.sort(),
    ).toEqual([...FUSED].sort());
    expect(response.search.hits.hits.every((h: any) => h._score === null)).toBe(
      true,
    );
  });

  describe('nearby notice over the kept set', () => {
    const MILE = 1609.344;
    const FAR_TOP = { b: 40 * MILE, a: 2 * MILE, c: 3 * MILE, d: 4 * MILE };
    const near = () => run({ ...COORDS_Q, sort: 'relevance' });
    const nearest = () => run({ ...COORDS_Q, sort: 'distance' });

    it('NF1. relevance sort: no distance band, nearby is some', async () => {
      proximityMeters = FAR_TOP;
      const result = await near();
      expect(result.nearby).toBe('some');
    });

    it('NF6. distance sort with a point: pure ES distance sort over the fused ids, nearby is some', async () => {
      proximityMeters = FAR_TOP;
      const result = await nearest();
      const main = mainRequest();
      expect(main.sort[0]).toHaveProperty('_geo_distance');
      expect(main.query.pinned).toBeUndefined();
      expect(
        mainFilterOf(main)
          .find((f: any) => f.ids)
          .ids.values.sort(),
      ).toEqual([...FUSED].sort());
      expect(result.nearby).toBe('some');
    });

    it('NF7. distance sort: every kept service past 25 miles is none', async () => {
      proximityMeters = {
        a: 30 * MILE,
        b: 31 * MILE,
        c: 32 * MILE,
        d: 33 * MILE,
      };
      expect((await nearest()).nearby).toBe('none');
    });

    it('NF10. distance sort, an unreadable distance value: no nearby, never none', async () => {
      proximityMeters = { a: NaN, b: NaN, c: NaN, d: NaN };
      expect((await nearest()).nearby).toBeUndefined();
    });

    it('NF13. distance sort, a service with no point (sort value "Infinity"): nearby from the others', async () => {
      proximityMeters = {
        a: 2 * MILE,
        b: 'Infinity',
        c: 3 * MILE,
        d: 4 * MILE,
      };
      expect((await nearest()).nearby).toBe('some');
    });

    it('NF14. distance sort, no kept service has a point: nearby is none', async () => {
      proximityMeters = {
        a: 'Infinity',
        b: 'Infinity',
        c: 'Infinity',
        d: 'Infinity',
      };
      expect((await nearest()).nearby).toBe('none');
    });

    const HEALTHY_DEGRADED_NOTES = 1;
    const degradedNotes = async (proximityFails: boolean) => {
      const spy = jest.spyOn(degradedScope, 'noteDegraded');
      mode = proximityFails ? 'reject-proximity' : 'ok';
      await near();
      const count = spy.mock.calls.length;
      spy.mockRestore();
      return count;
    };

    it('NF11. relevance sort, one unreadable distance value: no extra degraded mark', async () => {
      proximityMeters = { a: NaN };
      expect(await degradedNotes(false)).toBe(HEALTHY_DEGRADED_NOTES);
      expect(proximityRequests()).toHaveLength(1);
    });

    it('NF12. relevance sort, the proximity request fails: one more degraded mark', async () => {
      expect(await degradedNotes(true)).toBe(HEALTHY_DEGRADED_NOTES + 1);
    });

    it('NF9. distance sort, the proximity request fails: same order, no nearby', async () => {
      mode = 'reject-proximity';
      const result = await nearest();
      expect(
        mainFilterOf(mainRequest())
          .find((f: any) => f.ids)
          .ids.values.sort(),
      ).toEqual([...FUSED].sort());
      expect(result.nearby).toBeUndefined();
    });

    it('NF3. every kept service past 25 miles: nearby is none', async () => {
      proximityMeters = {
        a: 30 * MILE,
        b: 31 * MILE,
        c: 32 * MILE,
        d: 33 * MILE,
      };
      const result = await near();
      expect(result.nearby).toBe('none');
      expect(mainRequest().query.pinned.ids).toHaveLength(4);
    });

    it('NF4. the proximity request fails: today order and no nearby', async () => {
      mode = 'reject-proximity';
      const result = await near();
      expect(mainRequest().query.pinned.ids).toEqual(FUSED);
      expect(result.nearby).toBeUndefined();
    });

    it('NF5. no coords: no nearby', async () => {
      const result = await run({});
      expect(result.nearby).toBeUndefined();
    });
  });

  it('T2. v2 text + region + coords: no proximity request', async () => {
    await run(
      { ...COORDS_Q, sort: 'relevance' },
      {
        area: {
          regionIds: ['r1'],
          match: 'located_or_serving',
          unlocated: 'virtual',
        },
      },
    );

    expect(lists()).toHaveLength(3);
    expect(proximityRequests()).toHaveLength(0);
    expect(mainRequest().query.pinned.ids).toEqual(FUSED);
  });

  it('T3. v2 text + sort distance + coords: fusion runs, one distance read for nearby; ids filter only (no map-point filter, nothing hidden), count has ids only', async () => {
    const response = await run(
      { ...COORDS_Q, sort: 'distance' },
      { countCodes: ['N-HOU'] },
    );

    expect(lists()).toHaveLength(3);
    expect(proximityRequests()).toHaveLength(1);
    expect(response.judges).toEqual({ keyword_top: 12.5, vector_top: 0.61 });

    const main = mainRequest();
    expect(main.query.pinned).toBeUndefined();
    const filter = main.query.bool.filter;
    expect(filter).toContainEqual({ ids: { values: FUSED } });
    expect(main.sort[0]._geo_distance).toBeDefined();
    // No request carries a map-point filter: services with no point stay in.
    const hasPointFilter = { exists: { field: 'location.point' } };
    expect(filter).not.toContainEqual(hasPointFilter);
    for (const req of lists()) {
      expect(filterOf(req)).not.toContainEqual(hasPointFilter);
    }

    const count = requests.find((r) => r.aggs?.need_counts);
    expect(count.query.bool.filter).toContainEqual({
      ids: { values: FUSED },
    });
    expect(count.query.bool.filter).not.toContainEqual(hasPointFilter);
  });

  it('T4. v2 text + sort name: fusion runs; the main request sorts by name over the ids filter', async () => {
    await run({ sort: 'name' });

    expect(lists()).toHaveLength(3);
    const main = mainRequest();
    expect(main.query.pinned).toBeUndefined();
    expect(main.query.bool.filter).toContainEqual({ ids: { values: FUSED } });
    expect(main.sort[0]).toEqual({
      [HYBRID_SORT_FIELDS.name]: { order: 'asc' },
    });
  });

  it.each(['organization', 'distance'] as const)(
    'T4b. v2 text + sort %s (no coords): fusion runs',
    async (sort) => {
      await run({ sort });

      expect(lists()).toHaveLength(3);
      expect(proximityRequests()).toHaveLength(0);
    },
  );

  it('T5. 100 kept: the ids filter holds at most 100 ids and the total is the kept count; page 5 sends from=100', async () => {
    mode = 'long-lists';
    await build();
    const response = await run({ page: 5, limit: 25 });

    const main = requests.find((r) => r.size === 25 && r.min_score == null);
    const ids = main.query.pinned.ids;
    expect(ids).toHaveLength(100);
    expect(mainFilterOf(main).find((f: any) => f.ids).ids.values).toEqual(ids);
    expect(main.from).toBe(100);
    expect(main.track_total_hits).toBe(true);
    expect(response.search.hits.total.value).toBe(100);
  });

  it('T5b. page 2 with limit 3 over 4 kept ids: from=3 over the kept set', async () => {
    await run({ page: 2, limit: 3 });
    const main = requests.find((r) => r.size === 3 && r.min_score == null);
    expect(main.from).toBe(3);
    expect(main.query.pinned.ids).toEqual(FUSED);
  });

  const NEEDS = [
    { code: 'N-FOD-01', tier: 'tier2', score: 0.98 },
    { code: 'N-HOU-01', tier: 'tier1', score: 0.99 },
  ];
  const isTopScoreHead = (r: any) => r._source === false && r.size === 1;

  it('5. v2 fused with an active need boost, cutoff off: four lists, a need list, no top-score request', async () => {
    enabled = 'true';
    await build();
    await run({}, { needScores: NEEDS });

    const sent = lists();
    expect(sent).toHaveLength(4);
    expect(sent.map(kindOf).sort()).toEqual([
      'keyword',
      'need',
      'taxonomy',
      'vector',
    ]);

    const need = sent.find((r: any) => kindOf(r) === 'need');
    expect(need.query.bool.minimum_should_match).toBe(1);
    const clauses = need.query.bool.should;
    expect(clauses).toHaveLength(2);
    expect(clauses[0].rank_feature.field).toBe('sune_need_weights.N-FOD-01');
    expect(clauses[0].rank_feature.boost).toBeCloseTo(0.98);
    expect(clauses[1].rank_feature.field).toBe('sune_need_weights.N-HOU-01');
    expect(clauses[1].rank_feature.boost).toBeCloseTo(0.495);

    expect(requests.some(isTopScoreHead)).toBe(false);
    const main = mainRequest();
    expect(main.query.pinned).toBeDefined();
    expect(JSON.stringify(main.query.pinned.organic)).not.toContain(
      'rank_feature',
    );
  });

  describe('need tag bands (ISS-2891)', () => {
    const FOD = (w: number): NeedHit['source'] => ({
      sune_need_weights: { 'N-FOD-01': w },
    });
    const FOD_NEED = [{ code: 'N-FOD-01', tier: 'tier2', score: 1 }];
    const fusedIds = () => mainRequest().query.pinned.ids;

    beforeEach(async () => {
      enabled = 'true';
      await build();
    });

    it('B1. the need list asks for the need and urgency weights in _source', async () => {
      await run({}, { needScores: FOD_NEED });
      const need = lists().find((r: any) => kindOf(r) === 'need');
      expect(need._source).toEqual({
        includes: ['sune_need_weights', 'sune_urgency_weights'],
      });
      const keyword = lists().find((r: any) => kindOf(r) === 'keyword');
      expect(keyword._source).toBe(false);
    });

    it('B2. a need tag under 0.70 is out: the id gets no vote from the need list', async () => {
      overrides = {
        keyword: [],
        vector: [],
        taxonomy: [],
        need: [
          { id: 'hi', source: FOD(0.95) },
          { id: 'mid', source: FOD(0.8) },
          { id: 'low', source: FOD(0.6) },
          { id: 'none' },
        ],
      };
      await run({}, { needScores: FOD_NEED });
      expect(fusedIds()).toEqual(['hi', 'mid']);
    });

    it('B3. a need tag from 0.70 to 0.90 votes in full', async () => {
      overrides = {
        keyword: ['k1', 'k2', 'k3'],
        vector: [],
        taxonomy: [],
        need: [
          { id: 'm', source: FOD(0.95) },
          { id: 'n', source: FOD(0.8) },
        ],
      };
      await run({}, { needScores: FOD_NEED });
      expect(fusedIds()).toEqual(['k1', 'm', 'k2', 'n', 'k3']);
    });

    it('B4. a need tag at 0.90 and at 0.70 votes in full', async () => {
      overrides = {
        keyword: ['k1', 'k2', 'k3'],
        vector: [],
        taxonomy: [],
        need: [
          { id: 'm', source: FOD(0.9) },
          { id: 'n', source: FOD(0.7) },
        ],
      };
      await run({}, { needScores: FOD_NEED });
      expect(fusedIds()).toEqual(['k1', 'm', 'k2', 'n', 'k3']);
    });

    it('B5. every need hit dropped: an empty need list, the other lists still fuse', async () => {
      overrides = { need: [{ id: 'low', source: FOD(0.5) }] };
      await run({}, { needScores: FOD_NEED });
      expect(fusedIds()).toEqual(FUSED);
    });

    it('B6. the proximity re-fusion keeps the need item weights', async () => {
      overrides = {
        keyword: ['k1', 'k2', 'k3'],
        vector: [],
        taxonomy: [],
        need: [
          { id: 'm', source: FOD(0.95) },
          { id: 'n', source: FOD(0.8) },
          { id: 'low', source: FOD(0.1) },
        ],
      };
      await run({ ...COORDS_Q }, { needScores: FOD_NEED });
      expect(proximityRequests()).toHaveLength(1);
      expect(fusedIds()).toEqual(['m', 'n', 'k1', 'k3', 'k2']);
    });
  });

  it('5b. v2 fused with an active need boost, cutoff on: need list sent; every kept doc is pinned, so no scoring clauses', async () => {
    enabled = 'true';
    await build();
    await run({ relevance_cutoff: 'on' }, { needScores: NEEDS });

    expect(lists().map(kindOf)).toContain('need');
    expect(lists()).toHaveLength(4);
    const main = mainRequest();
    expect(main.query.pinned).toBeDefined();
    expect(JSON.stringify(main.query.pinned.organic)).not.toContain(
      'rank_feature',
    );
  });

  it('5c. every list rejects with an active need boost: the top-score request is sent and the organic query keeps the boost', async () => {
    enabled = 'true';
    mode = 'reject-all';
    await build();
    await run({}, { needScores: NEEDS });

    expect(requests.some(isTopScoreHead)).toBe(true);
    const main = mainRequest();
    expect(main.query.pinned).toBeUndefined();
    expect(JSON.stringify(main.query)).toContain('rank_feature');
  });

  it('5d. cutoff off: keyword and vector lists are sent before the taxonomy lookup resolves', async () => {
    let release!: () => void;
    taxonomyGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await build();
    const pending = run();

    for (let i = 0; i < 50 && lists().length < 2; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(lists().map(kindOf).sort()).toEqual(['keyword', 'vector']);

    release();
    await pending;
    expect(lists()).toHaveLength(3);
  });

  describe('graded eligibility demote', () => {
    const FOD_NEED = [{ code: 'N-FOD-01', tier: 'tier2', score: 1 }];
    const FOD = { sune_need_weights: { 'N-FOD-01': 0.95 } };
    const hivOnly = {
      elig_status: 'labelled',
      elig_restrictions: ['E-DIS-05:hiv'],
    };
    const eligRequests = () => requests.filter(isEligibilityRead);
    const fusedIds = () => mainRequest().query.pinned.ids;

    beforeEach(async () => {
      enabled = 'true';
      await build();
      overrides = {
        taxonomy: ['e'],
        need: [{ id: 'e', source: FOD }],
      };
      eligibilityDocs = { e: hivOnly };
    });

    it("without eligibility: no field read and today's order", async () => {
      await run({}, { needScores: FOD_NEED });
      expect(eligRequests()).toHaveLength(0);
      expect(fusedIds()[0]).toBe('e');
    });

    it('an HIV-only service ranked 1 in the taxonomy and need lists moves down', async () => {
      await run({}, { needScores: FOD_NEED, eligibility: { values: [] } });
      expect(eligRequests()).toHaveLength(1);
      expect(eligRequests()[0].query.ids.values).toEqual(['e']);
      expect(eligRequests()[0].track_total_hits).toBe(false);
      expect(fusedIds()).toEqual(['b', 'a', 'd', 'c', 'e']);
    });

    it('a named group keeps the order', async () => {
      await run(
        {},
        { needScores: FOD_NEED, eligibility: { values: ['E-DIS-05:hiv'] } },
      );
      expect(fusedIds()[0]).toBe('e');
    });

    it('keeps the keyword and vector votes of a demoted service', async () => {
      overrides = { ...overrides, keyword: ['e'], vector: ['e'] };
      await run({}, { needScores: FOD_NEED, eligibility: { values: [] } });
      expect(fusedIds()[0]).toBe('e');
    });

    describe('a name match', () => {
      const bailey = {
        name: 'HIV Housing',
        organization: { id: 'o1', name: 'Bailey Boushay House' },
      };
      beforeEach(() => {
        overrides = {
          keyword: ['x1', 'x2', 'e'],
          vector: ['x1'],
          taxonomy: ['e'],
          need: [{ id: 'e', source: FOD }],
          keywordSource: { e: bailey },
        };
      });

      it('keeps a full name query at rank 3 or better through the name lists', async () => {
        await run(
          { query: 'bailey boushay house' },
          {
            needScores: FOD_NEED,
            eligibility: { values: [] },
            nameWords: ['bailey', 'boushay', 'house'],
          },
        );
        expect(fusedIds().indexOf('e')).toBeLessThan(3);
      });

      describe('the name lift filter with a clear need', () => {
        const nameOnly = (needWeights: Record<string, number>) => {
          eligibilityDocs = {};
          overrides = {
            keyword: ['x1', 'x2', 'e'],
            vector: ['x1', 'x2'],
            taxonomy: [],
            need: [],
            keywordSource: { e: { ...bailey, sune_need_weights: needWeights } },
          };
        };
        const searchWith = (needScores: unknown[]) =>
          run(
            { query: 'boushay house' },
            {
              needScores,
              eligibility: { values: [] },
              nameWords: ['boushay', 'house'],
            },
          );

        it('a service tagged with another need loses the lift', async () => {
          nameOnly({ 'N-HOU-01': 0.95 });
          await searchWith(FOD_NEED);
          expect(fusedIds().indexOf('e')).toBe(2);
        });

        it('a service tagged with the clear need keeps the lift', async () => {
          nameOnly({ 'N-FOD-01': 0.95 });
          await searchWith(FOD_NEED);
          expect(fusedIds()[0]).toBe('e');
        });

        it('after a pick the filter is off: the service tagged with another need keeps the lift', async () => {
          nameOnly({ 'N-HOU-01': 0.95 });
          await searchWith([{ ...FOD_NEED[0], picked: true }]);
          expect(fusedIds()[0]).toBe('e');
        });
      });
    });

    it("a failed field read keeps today's order, warns and marks degraded", async () => {
      eligibilityFails = true;
      const spy = jest.spyOn(degradedScope, 'noteDegraded');
      const warn = jest.spyOn((service as any).logger, 'warn');
      await run({}, { needScores: FOD_NEED, eligibility: { values: [] } });
      expect(fusedIds()[0]).toBe('e');
      expect(spy).toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Eligibility fields read failed'),
      );
    });

    it('an index with no labelled documents skips the field read', async () => {
      eligibilityDocs = {};
      await run({}, { needScores: FOD_NEED, eligibility: { values: [] } });
      expect(eligRequests()).toHaveLength(0);
      expect(fusedIds()[0]).toBe('e');
    });

    describe('when the ml-broker eligibility answer failed', () => {
      const unavailable = { values: [], unavailable: true };

      it('marks degraded only when a read service has a card', async () => {
        const spy = jest.spyOn(degradedScope, 'noteDegraded');
        const degradedCalls = async (docs: typeof eligibilityDocs) => {
          eligibilityDocs = docs;
          spy.mockClear();
          await run({}, { needScores: FOD_NEED, eligibility: unavailable });
          expect(fusedIds()[0]).toBe('e');
          return spy.mock.calls.length;
        };
        const withoutCard = await degradedCalls({ z: hivOnly });
        const withCard = await degradedCalls({ e: hivOnly });
        expect(withCard).toBe(withoutCard + 1);
      });

      it('does not mark degraded for a labelled service with no restrictions', async () => {
        const spy = jest.spyOn(degradedScope, 'noteDegraded');
        const base = async (docs: typeof eligibilityDocs) => {
          eligibilityDocs = docs;
          spy.mockClear();
          await run({}, { needScores: FOD_NEED, eligibility: unavailable });
          return spy.mock.calls.length;
        };
        const withoutCard = await base({ z: hivOnly });
        const noRestrictions = await base({
          e: { elig_status: 'labelled', elig_restrictions: [] },
        });
        expect(noRestrictions).toBe(withoutCard);
      });
    });

    it('v1 sends no field read', async () => {
      await run({}, { rankingVersion: undefined, eligibility: { values: [] } });
      expect(eligRequests()).toHaveLength(0);
    });
  });

  it('6. the vector list fails: keyword and taxonomy still fuse, no judges, a warning', async () => {
    mode = 'reject-vector';
    const warn = jest.spyOn((service as any).logger, 'warn');
    const response = await run();

    const main = mainRequest();
    expect(main.query.pinned.ids).toEqual(['c', 'a', 'b']);
    expect(response.judges).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('vector'));
    expect(response.search.hits.total.value).toBe(3);
  });

  it('6b. no embedding (the vector list failed): keyword and taxonomy fuse, a warning', async () => {
    jest
      .spyOn(service, 'embedQuery')
      .mockRejectedValue(new Error('embed down'));
    const warn = jest.spyOn((service as any).logger, 'warn');
    const response = await run();

    expect(lists().map(kindOf)).toEqual(['keyword']);
    expect(mainRequest().query.pinned.ids).toEqual(KEYWORD);
    expect(response.judges).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('vector'));
  });

  it('6c. every list fails: the summed request (no ids filter, no pinned) and a warning', async () => {
    mode = 'reject-all';
    const warn = jest.spyOn((service as any).logger, 'warn');
    const response = await run();

    const main = mainRequest();
    expect(main.query.pinned).toBeUndefined();
    expect(JSON.stringify(main.query)).not.toContain('"ids"');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('summed'));
    expect(response.judges).toBeUndefined();
    expect(response.search.hits.total.value).toBe(1234);
    expect(response.search.hits.hits[0]._score).toBe(42);
  });

  it('7. the proximity list fails: the relevance order stays and the membership is the kept set', async () => {
    mode = 'reject-proximity';
    const warn = jest.spyOn((service as any).logger, 'warn');
    await run({ ...COORDS_Q, sort: 'relevance' });

    const main = mainRequest();
    expect(main.query.pinned.ids).toEqual(FUSED);
    expect(mainFilterOf(main).find((f: any) => f.ids).ids.values).toEqual(
      FUSED,
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('proximity'));
  });

  describe('weak-match judges (ISS-2796, Lucas 2026-11-18)', () => {
    it('J1. fused search returns the top raw score of the keyword and vector lists', async () => {
      const response = await run();
      expect(response.judges).toEqual({ keyword_top: 12.5, vector_top: 0.61 });
    });

    it('J2. lists with no hits: both judges are 0', async () => {
      mode = 'empty-lists';
      const response = await run();
      expect(response.judges).toEqual({ keyword_top: 0, vector_top: 0 });
    });

    it('J3. the vector list rejects: no judges', async () => {
      mode = 'reject-vector';
      const response = await run();
      expect(response.judges).toBeUndefined();
    });

    it('J5. a partial vector list: no judges, and the answer is degraded', async () => {
      const noted = jest.spyOn(degradedScope, 'noteDegraded');
      mode = 'partial-vector';
      const response = await run();
      expect(response.judges).toBeUndefined();
      expect(noted).toHaveBeenCalled();
    });

    it('J4. v1 has no judges; coords and any sort have them (fusion runs everywhere)', async () => {
      expect((await run({}, { rankingVersion: undefined })).judges).toBe(
        undefined,
      );
      const judges = { keyword_top: 12.5, vector_top: 0.61 };
      expect(
        (await run({ coords: [-93.1, 44.9], distance: 25 })).judges,
      ).toEqual(judges);
      expect((await run({ sort: 'name' })).judges).toEqual(judges);
    });
  });

  describe('one search: fusion plan and picks', () => {
    const PICK = [{ code: 'N-FOD-01', tier: 'tier2', score: 1, picked: true }];
    const taggedHit: NeedHit = {
      id: 'n1',
      source: { sune_need_weights: { 'N-FOD-01': 0.95 } },
    };
    const planOf = (textWeight: number, cutMode: string) =>
      jest.fn().mockReturnValue({ textWeight, cut: cutMode });
    const fusedIds = () => mainRequest().query.pinned.ids;

    beforeEach(async () => {
      enabled = 'true';
      await build();
      overrides = { need: [taggedHit] };
    });

    it('a weak plan weighs text 0.25 and a pick 4: the picked service leads', async () => {
      await run({}, { needScores: PICK, fusionPlanFor: planOf(0.25, 'never') });
      expect(fusedIds()).toEqual(['n1', ...FUSED]);
    });

    const planWith = (needWeight: number) =>
      jest.fn().mockReturnValue({ textWeight: 1, needWeight, cut: 'always' });

    it('a plan needWeight of 2 keeps the picked service first', async () => {
      await run({}, { needScores: PICK, fusionPlanFor: planWith(2) });
      expect(fusedIds()[0]).toBe('n1');
    });

    it('a plan needWeight of 0.5 lets text agreement lead', async () => {
      await run({}, { needScores: PICK, fusionPlanFor: planWith(0.5) });
      expect(fusedIds()[0]).toBe('b');
    });

    it('equal need scores take equal ranks in the near-you order: the nearer service leads', async () => {
      overrides = {
        need: [
          { ...taggedHit, score: 3 },
          { ...taggedHit, id: 'n2', score: 3 },
        ],
        keyword: [],
        vector: [],
        taxonomy: [],
      };
      proximityMeters = { n1: 5000, n2: 1000 };
      await run(
        { coords: [-93.1, 44.9], distance: 25, sort: 'relevance' },
        {
          needScores: PICK,
          fusionPlanFor: jest.fn().mockReturnValue({
            textWeight: 1,
            needWeight: 1,
            tieAwareNeeds: true,
            cut: 'always',
          }),
        },
      );
      const ids = mainRequest().query.pinned.ids;
      expect(ids.slice(0, 2)).toEqual(['n2', 'n1']);
    });

    it('a name lift keeps tied need ranks in the Nearest first floor', async () => {
      (service as any).runClassifyIndependentStage.mockRestore();
      const tied = Array.from({ length: 80 }, (_, i) => ({
        ...taggedHit,
        id: `n${i + 1}`,
        score: 3,
      }));
      overrides = {
        need: tied,
        keyword: ['e'],
        vector: [],
        taxonomy: [],
        keywordSource: {
          e: {
            name: 'HIV Housing',
            organization: { id: 'o1', name: 'Bailey Boushay House' },
          },
        },
      };
      await run(
        {
          coords: [-93.1, 44.9],
          distance: 25,
          sort: 'distance',
          relevance_cutoff: 'on',
        },
        {
          needScores: PICK,
          nameWords: ['bailey', 'boushay', 'house'],
          fusionPlanFor: jest.fn().mockReturnValue({
            textWeight: 1,
            needWeight: 10,
            tieAwareNeeds: true,
            cut: 'always',
          }),
        },
      );
      expect(
        (mainRequest().query.bool.filter as any[]).find((f) => f.ids).ids
          .values,
      ).toContain('n80');
    });

    it('the plan reads the judges and whether crisis pins lead', async () => {
      const fusionPlanFor = planOf(1, 'always');
      await run({}, { fusionPlanFor });
      expect(fusionPlanFor).toHaveBeenCalledTimes(1);
      expect(fusionPlanFor).toHaveBeenCalledWith(
        { keyword_top: 12.5, vector_top: 0.61 },
        false,
      );
    });

    it('no plan: full text weight, a guess does not outrank strong text', async () => {
      await run({}, { needScores: [{ ...PICK[0], picked: false }] });
      expect(fusedIds()[0]).toBe('b');
    });

    it('cut never with sort=distance and a point: the strong-match floor does not apply', async () => {
      overrides = {};
      await run(
        { coords: [-93.1, 44.9], distance: 25, sort: 'distance' },
        { fusionPlanFor: planOf(0.25, 'never') },
      );
      const ids = mainRequest().query.bool.filter.find((f: any) => f.ids).ids
        .values;
      expect([...ids].sort()).toEqual([...FUSED].sort());
    });

    describe('sort=distance with a point: the strong-match floor follows the relevance cut', () => {
      const NEAREST = { coords: [-93.1, 44.9], distance: 25, sort: 'distance' };
      const keptIds = () =>
        mainRequest().query.bool.filter.find((f: any) => f.ids).ids.values;

      beforeEach(() => {
        (service as any).runClassifyIndependentStage.mockRestore();
        overrides = {
          keyword: ['b', 'a', 'c', 'd'],
          vector: ['b', 'a'],
          taxonomy: ['b'],
        };
      });

      it('cut on: a service far below the top fused score drops out', async () => {
        await run({ ...NEAREST, relevance_cutoff: 'on' });
        expect(keptIds()).not.toContain('d');
      });

      it('cut off: the floor does not apply and the weak service stays', async () => {
        await run(NEAREST);
        expect([...keptIds()].sort()).toEqual([...FUSED].sort());
      });

      it('one strong name match does not lift the floor over the other results', async () => {
        overrides = {
          keyword: ['x1', 'e', 'x2'],
          vector: ['x1', 'e', 'x2'],
          taxonomy: ['e'],
          keywordSource: {
            e: {
              name: 'HIV Housing',
              organization: { id: 'o1', name: 'Bailey Boushay House' },
            },
          },
        };
        const response = await run(
          { ...NEAREST, relevance_cutoff: 'on' },
          { nameWords: ['bailey', 'boushay', 'house'] },
        );
        expect([...keptIds()].sort()).toEqual(
          expect.arrayContaining(['e', 'x1', 'x2']),
        );
        expect(response.relevance_cutoff.kept).toBe(keptIds().length);
      });
    });

    it('cut never: no cut is applied or reported', async () => {
      (service as any).runClassifyIndependentStage.mockRestore();
      const response = await run(
        { relevance_cutoff: 'on' },
        { fusionPlanFor: planOf(1, 'never') },
      );
      expect(response.relevance_cutoff).toBeUndefined();
      expect(fusedIds()).toEqual(FUSED);
    });
  });

  describe('browse with picks (B1)', () => {
    const PICK = [{ code: 'N-FOD-01', tier: 'tier2', score: 1, picked: true }];
    const extra = { needScores: PICK, selectedNeeds: ['N-FOD-01'] };
    const browse = { query: '', page: 2, limit: 25 };
    const page = () => requests.find((r) => r.track_total_hits === true);

    beforeEach(async () => {
      enabled = 'true';
      await build();
      overrides = {
        need: [
          { id: 'n1', source: { sune_need_weights: { 'N-FOD-01': 0.95 } } },
        ],
      };
    });

    it('fused ids lead the page; membership, paging and total stay the browse', async () => {
      const response = await run(browse, extra);
      const main = page();
      expect(main.query.pinned.ids[0]).toBe('n1');
      expect(main.from).toBe(25);
      expect(JSON.stringify(main.query.pinned.organic)).not.toContain('"ids"');
      expect(response.search.hits.total.value).toBe(1234);
      expect(response.judges).toBeUndefined();
    });

    it('pinned-first orders the browse list, not the fused page', async () => {
      searchConfig = { pinned_resources_mode: 'top' };
      await run(browse, extra);
      const tiered = requests.filter((r) =>
        JSON.stringify(r.sort ?? []).includes('"pinned"'),
      );
      expect(tiered).toHaveLength(1);
      expect(tiered[0]).not.toBe(page());
    });

    it('C1: a browse sends the need list only, no keyword, vector or taxonomy list', async () => {
      await run(browse, extra);
      expect(lists().map(kindOf).sort()).toEqual(['need']);
    });

    it('a browse with no picks does not fuse', async () => {
      await run(browse);
      expect(page().query.pinned).toBeUndefined();
    });

    it('a distance sort with a point does not fuse', async () => {
      await run({ ...browse, sort: 'distance', coords: [-93.1, 44.9] }, extra);
      expect(page().query.pinned).toBeUndefined();
    });
  });

  describe('pins (plan rule 7)', () => {
    const pins = (
      q: Record<string, unknown>,
      extra: Record<string, unknown> = {},
    ) =>
      service
        .buildPinsRequest({
          headers,
          query: { ...baseQuery, ...q },
          rankingVersion: 'v2',
          ...extra,
        } as any)
        .then((built) => built.request as any);

    it('P1. v2 text: the pins request carries the kept ids filter', async () => {
      const request = await pins({});

      expect(lists()).toHaveLength(3);
      expect(request.query.pinned.ids).toEqual(FUSED);
      expect(mainFilterOf(request)).toContainEqual({ ids: { values: FUSED } });
    });

    it('P2. v2 text with active needs: the need list joins the kept set', async () => {
      enabled = 'true';
      await build();
      await pins({}, { needScores: NEEDS });

      expect(lists().map(kindOf).sort()).toEqual([
        'keyword',
        'need',
        'taxonomy',
        'vector',
      ]);
    });

    it('P3. v2 empty text: unchanged, no lists and no ids filter', async () => {
      const request = await pins({ query: '' });

      expect(lists()).toHaveLength(0);
      expect(request.query.pinned).toBeUndefined();
      expect(JSON.stringify(request.query)).not.toContain('"ids"');
    });

    it('P4. every list fails: pins keep today membership, with a warning', async () => {
      mode = 'reject-all';
      const warn = jest.spyOn((service as any).logger, 'warn');
      const request = await pins({});

      expect(request.query.pinned).toBeUndefined();
      expect(JSON.stringify(request.query)).not.toContain('"ids"');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('summed'));
    });

    const tab = {
      needScores: [{ code: 'N-FOD-01', tier: 'tier2', score: 1, picked: true }],
      memberNeeds: [['N-FOD-01']],
      memberStrong: true,
    };

    it('P6. a need tab whose need list fails says so, so empty pins are not read as none', async () => {
      enabled = 'true';
      await build();
      mode = 'reject-all';
      const built = await service.buildPinsRequest({
        headers,
        query: { ...baseQuery },
        rankingVersion: 'v2',
        ...tab,
      } as any);
      expect(built.needListFailed).toBe(true);
    });

    it('P7. a need tab with a good need list is not marked failed', async () => {
      enabled = 'true';
      await build();
      overrides = {
        need: [
          { id: 'n1', source: { sune_need_weights: { 'N-FOD-01': 0.95 } } },
        ],
      };
      const built = await service.buildPinsRequest({
        headers,
        query: { ...baseQuery },
        rankingVersion: 'v2',
        ...tab,
      } as any);
      expect(built.needListFailed).toBeUndefined();
      expect(JSON.stringify(built.request.query)).toContain('"sune_needs"');
    });

    it('P8. an all-needs tab keeps only services with a label-weight tag in every area', async () => {
      enabled = 'true';
      await build();
      overrides = {
        need: [
          {
            id: 'food-only',
            source: {
              sune_need_weights: { 'N-FOD-01': 0.95, 'N-HOU-02': 0.5 },
            },
          },
          {
            id: 'both',
            source: {
              sune_need_weights: { 'N-FOD-01': 0.95, 'N-HOU-02': 0.9 },
            },
          },
        ],
      };
      const built = await service.buildPinsRequest({
        headers,
        query: { ...baseQuery },
        rankingVersion: 'v2',
        needScores: [
          { code: 'N-FOD-01', tier: 'tier2', score: 1, picked: true },
          { code: 'N-HOU-02', tier: 'tier2', score: 1, picked: true },
        ],
        memberNeeds: [['N-FOD-01'], ['N-HOU-02']],
        memberStrong: true,
      } as any);
      const sent = JSON.stringify(built.request.query);
      expect(sent).toContain('"ids":{"values":["both"]}');
      expect(sent).not.toContain('food-only');
    });

    it('P5. v1 pins: no lists', async () => {
      await service.buildPinsRequest({
        headers,
        query: { ...baseQuery },
      } as any);
      expect(lists()).toHaveLength(0);
    });
  });

  it('8. v2 with relevance_cutoff on: the lists carry the cutoff ids filter', async () => {
    await run({ relevance_cutoff: 'on' });

    const sent = lists();
    expect(sent).toHaveLength(3);
    const mainFilter = mainRequest().query.pinned.organic.bool.filter;
    const idsFilter = mainFilter.find((f: any) => f.ids);
    expect(idsFilter).toBeDefined();
    for (const req of sent) {
      const filter = filterOf(req);
      // The cutoff ids filter, not the kept ids the main request adds last.
      expect(
        filter.filter((f: any) => f.ids).map((f: any) => f.ids.values),
      ).toHaveLength(1);
      expect(filter.find((f: any) => f.ids).ids.values).not.toEqual(FUSED);
    }
  });

  it('9. v2 fused cut with a facet filter: lists run without it, the fused ids are narrowed after', async () => {
    fusedCutoffFlag = true;
    narrowKeeps = ['a', 'c'];
    const facet = { focus_population: 'Single Women' };

    const res = await run({ relevance_cutoff: 'on', filters: facet });

    const facetOf = (r: any) => JSON.stringify(r).includes('Single Women');
    expect(lists().length).toBeGreaterThan(0);
    expect(lists().some(facetOf)).toBe(false);
    const narrow = requests.filter(isNarrow);
    expect(narrow).toHaveLength(1);
    expect(facetOf(narrow[0])).toBe(true);
    expect(res.search.hits.hits.length).toBeGreaterThanOrEqual(0);
    const mainIds = mainFilterOf(mainRequest()).find((f: any) => f.ids);
    expect(mainIds.ids.values).toEqual(['a', 'c']);
  });

  it('9c. v2 fused cut with a facet filter: the facet counts run over the cut ids, not narrowed by the facet', async () => {
    fusedCutoffFlag = true;
    narrowKeeps = ['a'];
    jest
      .spyOn((service as any).tenantConfigService, 'getFacets')
      .mockResolvedValue([{ facet: 'focus_population', name: 'Population' }]);

    const res = await run({
      relevance_cutoff: 'on',
      filters: { focus_population: 'Single Women' },
    });

    const facetRequest = requests.find(
      (r) => r.size === 0 && r.aggs?.scope_focus_population,
    );
    const ids = facetRequest.query.bool.filter.find((f: any) => f.ids);
    expect(ids.ids.values).toEqual(['b', 'a', 'c', 'd']);
    expect(JSON.stringify(facetRequest.query)).not.toContain('Single Women');
    const mainIds = mainFilterOf(mainRequest()).find((f: any) => f.ids);
    expect(mainIds.ids.values).toEqual(['a']);
    expect(res.facets).toEqual([]);
  });

  it('9d. v2 fused search with no cut and a facet filter: the facet counts run over the page ids', async () => {
    fusedCutoffFlag = false;
    jest
      .spyOn((service as any).tenantConfigService, 'getFacets')
      .mockResolvedValue([{ facet: 'focus_population', name: 'Population' }]);

    await run({
      relevance_cutoff: 'off',
      filters: { focus_population: 'Single Women' },
    });

    const facetRequest = requests.find(
      (r) => r.size === 0 && r.aggs?.scope_focus_population,
    );
    const ids = facetRequest.query.bool.filter.find((f: any) => f.ids);
    const mainIds = mainFilterOf(mainRequest()).find((f: any) => f.ids);
    expect(ids.ids.values).toEqual(mainIds.ids.values);
    expect(requests.filter(isNarrow)).toHaveLength(0);
  });

  it('9e. v2 fused cut: a failed narrowing call marks the response degraded and keeps the facet filter', async () => {
    fusedCutoffFlag = true;
    narrowFails = true;

    const { result, degraded } = await degradedScope.runTrackingDegraded(() =>
      run({
        relevance_cutoff: 'on',
        filters: { focus_population: 'Single Women' },
      }),
    );

    expect(degraded).toBe(true);
    expect(result.search.hits).toBeDefined();
    expect(JSON.stringify(mainRequest().query)).toContain('Single Women');
    expect(mainRequest().query.pinned).toBeUndefined();
  });

  it('9f. v2 fused search: a failed facet call marks the response degraded, the page still returns', async () => {
    facetFails = true;
    jest
      .spyOn((service as any).tenantConfigService, 'getFacets')
      .mockResolvedValue([{ facet: 'focus_population', name: 'Population' }]);

    const { result, degraded } = await degradedScope.runTrackingDegraded(() =>
      run({
        relevance_cutoff: 'off',
        filters: { focus_population: 'Single Women' },
      }),
    );

    expect(degraded).toBe(true);
    expect(result.search.hits.hits.length).toBeGreaterThan(0);
  });

  it('9g. the narrowing call never asks for 10000 hits or more', async () => {
    const ids = Array.from({ length: 12000 }, (_, i) => `id-${i}`);
    const esSearch = (service as any).elasticsearchService.search as jest.Mock;
    esSearch.mockClear();
    esSearch.mockImplementation((req: any) =>
      Promise.resolve({
        hits: {
          hits: req.query.bool.filter
            .find((f: any) => f.ids)
            .ids.values.slice(0, 2)
            .map((id: string) => ({ _id: id })),
        },
      }),
    );

    const kept: Set<string> = await (service as any).matchingIds({
      index: 'i',
      preference: 'p',
      ids,
      filters: [],
    });

    const sizes = esSearch.mock.calls.map(([r]: any[]) => r.size);
    expect(Math.max(...sizes)).toBeLessThan(10000);
    expect(sizes.length).toBeGreaterThan(1);
    expect(kept.size).toBe(sizes.length * 2);
  });

  it('9b. v2 fused cut without a facet filter: no narrowing call', async () => {
    fusedCutoffFlag = true;

    await run({ relevance_cutoff: 'on' });

    expect(requests.filter(isNarrow)).toHaveLength(0);
  });

  it('10. empty query, v2: no fusion and no ids filter; distance with coords, name without', async () => {
    await run({
      query: '',
      coords: [-93.1, 44.9],
      distance: 25,
      sort: 'distance',
    });
    const withCoords = mainRequest();
    expect(lists()).toHaveLength(0);
    expect(proximityRequests()).toHaveLength(0);
    expect(withCoords.sort[0]._geo_distance).toBeDefined();
    expect(JSON.stringify(withCoords.query)).not.toContain('"ids"');
    expect(withCoords.query.pinned).toBeUndefined();

    await build();
    await run({ query: '', sort: 'name' });
    const noCoords = mainRequest();
    expect(lists()).toHaveLength(0);
    expect(noCoords.sort[0]).toEqual({
      [HYBRID_SORT_FIELDS.name]: { order: 'asc' },
    });
    expect(JSON.stringify(noCoords.query)).not.toContain('"ids"');
  });

  describe('v2 sort values (Lucas 2026-11-18)', () => {
    const F = HYBRID_SORT_FIELDS;
    const asc = (field: string) => ({ [field]: { order: 'asc' } });
    const COORDS = [-76.6122, 39.2904];
    const geoTier = {
      _geo_distance: {
        'location.point': { lon: COORDS[0], lat: COORDS[1] },
        order: 'asc',
        unit: 'm',
        mode: 'min',
      },
    };

    beforeEach(async () => {
      searchConfig = { pinned_resources_mode: 'ignore' };
      await build();
    });

    it('relevance, no coords: _score then id; the fused path runs', async () => {
      await run({ sort: 'relevance' });

      expect(lists()).toHaveLength(3);
      expect(mainRequest().query.pinned).toBeDefined();
      expect(mainRequest().sort).toEqual(['_score', asc(F.id)]);
    });

    it('distance with coords: _geo_distance tier then id; the kept set is re-ordered by distance', async () => {
      await run({ sort: 'distance', coords: COORDS });

      expect(lists()).toHaveLength(3);
      expect(mainRequest().query.pinned).toBeUndefined();
      expect(mainRequest().sort).toEqual([geoTier, asc(F.id)]);
    });

    it('distance with no coords: the fused order, _score then id (ISS-1367)', async () => {
      await run({ sort: 'distance' });

      expect(lists()).toHaveLength(3);
      expect(mainRequest().query.pinned.ids).toEqual(FUSED);
      expect(mainRequest().sort).toEqual(['_score', asc(F.id)]);
    });

    it('name: ascending on the hybrid name field then id over the kept set', async () => {
      await run({ sort: 'name' });

      expect(lists()).toHaveLength(3);
      expect(mainRequest().sort).toEqual([asc(F.name), asc(F.id)]);
    });

    it('organization: ascending on organization name, then name, then id over the kept set', async () => {
      await run({ sort: 'organization' });

      expect(lists()).toHaveLength(3);
      expect(mainRequest().sort).toEqual([
        asc(F.organizationName),
        asc(F.name),
        asc(F.id),
      ]);
    });
  });
  // v1 must build the same request as origin/development (plan test 9). The
  // fixtures were recorded from the code before the simple location model.
  describe('9. v1 request is unchanged by the simple location model', () => {
    const cases = [
      ['relevance', { coords: [-93.1, 44.9], distance: 25, sort: 'relevance' }],
      ['distance', { coords: [-93.1, 44.9], distance: 25, sort: 'distance' }],
      ['no-coords', { sort: 'relevance' }],
      ['name', { coords: [-93.1, 44.9], distance: 25, sort: 'name' }],
      [
        'organization',
        { coords: [-93.1, 44.9], distance: 25, sort: 'organization' },
      ],
    ] as const;
    it.each(cases)('v1 text + %s', async (name, q) => {
      await run({ ...q }, { rankingVersion: undefined });
      const file = join(
        __dirname,
        '__fixtures__',
        `v1-hybrid-request-${name}.json`,
      );
      const actual = JSON.parse(JSON.stringify(mainRequest()));
      if (shouldRecordFixture()) {
        writeFileSync(file, JSON.stringify(actual, null, 2) + '\n');
      }
      expect(lists()).toHaveLength(0);
      expect(actual).toEqual(JSON.parse(readFileSync(file, 'utf8')));
    });
  });
});
