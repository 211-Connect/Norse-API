import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { HybridSearchService } from './hybrid-search.service';
import * as nameMatch from './internal/name-match/name-match';
import { SERVICE_KEY_SOURCE } from './internal/ranking/service-dedupe';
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

type Mode = 'ok' | 'reject-vector' | 'reject-page';

// Lists as Elasticsearch would return them. Hand-worked RRF (k = 60):
//   b = 1/62 + 1/61 = 0.032522
//   a = 1/61 + 1/63 = 0.032266
//   c = 1/63 + 1/61 = 0.032266 (ties a; a's best rank is in an earlier list)
//   d = 1/62        = 0.016129
const KEYWORD = ['a', 'b', 'c'];
const VECTOR = ['b', 'd', 'a'];
const TAXONOMY = ['c'];
const NEED = ['n1'];
// What the keyword list returns when the request asks for a `_source` (name match).
const KEYWORD_SOURCES: Record<string, any> = {
  a: {
    name: 'Shelter beds',
    organization: { id: 'org-1', name: 'Compass Housing Alliance' },
  },
  b: {
    name: 'Laundry',
    organization: { id: 'org-2', name: 'Other Org' },
  },
  c: {
    name: 'Day center',
    organization: { id: 'org-1', name: 'Compass Housing Alliance' },
  },
};
describe('HybridSearchService — v2 pinned gate (Lucas 2026-11-18)', () => {
  let service: HybridSearchService;
  let requests: any[];
  let mode: Mode;
  let gateMode: 'ok' | 'reject';
  let enabled: string | undefined;
  let taxonomyGate: Promise<void> | undefined;
  let searchConfig: Record<string, unknown>;
  let keywordMode: 'ok' | 'reject' | 'timed-out' | 'shard-failed';
  let pinMeters: number | 'reject' | undefined;
  let pinLocality: string | undefined;
  let keywordSources: Record<string, any>;
  let gatePinned: { _id: string; _score: number; _source?: unknown }[];
  let pinPoint: { lat: number; lon: number } | 'reject' | undefined;
  let needHits: { _id: string; _source: unknown }[] | undefined;
  let docPoints: Record<string, { lat: number; lon: number }> | 'reject';

  const hitsOf = (ids: string[]) => ({
    hits: { hits: ids.map((id) => ({ _id: id })) },
  });
  const isList = (r: any) =>
    (r._source === false || Array.isArray(r._source)) &&
    r.size === 100 &&
    r.min_score == null;
  const isGate = (r: any) => r.size === 0 && r.aggs?.pinned && r.aggs?.other;
  const kindOf = (r: any) =>
    r.query.script_score
      ? r.query.script_score.query.bool.should
        ? 'taxonomy'
        : 'vector'
      : r.query.bool.should?.[0]?.rank_feature
        ? 'need'
        : 'keyword';

  const build = async () => {
    requests = [];
    const esSearch = jest.fn((req: any) => {
      if (req.index === 'hybrid_taxonomies') {
        return taxonomyGate
          ? taxonomyGate.then(() => taxonomyResponse)
          : Promise.resolve(taxonomyResponse);
      }
      requests.push(req);
      const pinDistanceIds = req.query?.bool?.filter?.find?.((f: any) => f.ids)
        ?.ids?.values;
      if (
        pinMeters !== undefined &&
        pinDistanceIds?.length === 1 &&
        pinDistanceIds[0] === 'p1' &&
        req.sort
      ) {
        if (pinMeters === 'reject')
          return Promise.reject(new Error('geo down'));
        return Promise.resolve({
          hits: { hits: [{ _id: 'p1', sort: [pinMeters] }] },
        });
      }
      if (
        docPoints !== undefined &&
        pinDistanceIds?.length > 1 &&
        Array.isArray(req._source) &&
        req._source.includes('location.point') &&
        !req.sort
      ) {
        if (docPoints === 'reject') return Promise.reject(new Error('es down'));
        const points = docPoints;
        return Promise.resolve({
          hits: {
            hits: pinDistanceIds.map((id: string) => ({
              _id: id,
              _source: points[id] ? { location: { point: points[id] } } : {},
            })),
          },
        });
      }
      if (
        pinPoint !== undefined &&
        pinDistanceIds?.length === 1 &&
        pinDistanceIds[0] === 'p1' &&
        !req.sort
      ) {
        if (pinPoint === 'reject') return Promise.reject(new Error('es down'));
        return Promise.resolve({
          hits: {
            hits: [{ _id: 'p1', _source: { location: { point: pinPoint } } }],
          },
        });
      }
      if (isGate(req)) {
        if (gateMode === 'reject')
          return Promise.reject(new Error('gate down'));
        return Promise.resolve({
          hits: { hits: [] },
          aggregations: {
            pinned: {
              top: {
                hits: {
                  hits: gatePinned.map((hit) =>
                    hit._id === 'p1' &&
                    req.aggs.pinned.aggs.top.top_hits._source.includes(
                      'location.point',
                    ) &&
                    pinPoint !== undefined &&
                    pinPoint !== 'reject'
                      ? { ...hit, _source: { location: { point: pinPoint } } }
                      : hit,
                  ),
                },
              },
            },
            other: { top: { hits: { hits: [{ _id: 'o1', _score: 10 }] } } },
          },
        });
      }

      if (needHits && req._source?.includes?.[0] === 'sune_need_weights') {
        return Promise.resolve({ hits: { hits: needHits } });
      }

      if (isList(req)) {
        const kind = kindOf(req);
        if (kind === 'keyword' && keywordMode === 'reject') {
          return Promise.reject(new Error('keyword down'));
        }
        if (kind === 'keyword' && Array.isArray(req._source)) {
          return Promise.resolve({
            timed_out: keywordMode === 'timed-out',
            _shards: { failed: keywordMode === 'shard-failed' ? 1 : 0 },
            hits: {
              hits: KEYWORD.map((id) => ({
                _id: id,
                _source: keywordSources[id],
              })),
            },
          });
        }
        if (kind === 'vector' && mode === 'reject-vector') {
          return Promise.reject(new Error('es down'));
        }
        return Promise.resolve(
          hitsOf(
            kind === 'keyword'
              ? KEYWORD
              : kind === 'vector'
                ? VECTOR
                : kind === 'need'
                  ? NEED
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
          useValue: { search: esSearch, count: jest.fn() },
        },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'EMBEDDING_BASE_URL') return 'https://embed.example';
              if (key === 'EMBEDDING_MODEL') return 'model-x';
              if (key === 'RUNPOD_API_KEY') return 'key';
              if (key === 'NEED_BOOST_ENABLED') return enabled;
              if (key === 'V2_PIN_LOCALITY') return pinLocality;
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
        stage({ ...o, fusedCutoff: false }, r),
      );
    jest.spyOn(service, 'embedQuery').mockResolvedValue([0.1, 0.2, 0.3, 0.4]);
  };

  const baseQuery = {
    query: 'medicare',
    page: 1,
    limit: 25,
    filters: {},
    distance: 0,
    taxonomy: [] as string[],
  } as any;
  const SEA = [-122.33, 47.61];

  const gates = () => requests.filter(isGate);
  const mainRequest = () =>
    requests.find((r) => r.size === 25 && r.min_score == null);
  const shouldOf = (r: any) =>
    (r.query.function_score?.query ?? r.query).bool.should as any[];
  const pinnedBonus = (r: any) =>
    shouldOf(r).some((c) => c.constant_score?.filter?.term?.pinned === true);
  const priorityFn = (r: any) =>
    JSON.stringify(r.query).includes('field_value_factor');
  const gateTier = (r: any) =>
    shouldOf(r).find((c) => c.constant_score?.filter?.ids);
  const pinnedSortTier = (r: any) =>
    JSON.stringify(r.sort).includes('"pinned"');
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
    keywordSources = KEYWORD_SOURCES;
    gateMode = 'ok';
    enabled = undefined;
    taxonomyGate = undefined;
    keywordMode = 'ok';
    pinMeters = undefined;
    pinPoint = undefined;
    needHits = undefined;
    docPoints = undefined as never;
    pinLocality = 'true';
    gatePinned = [
      { _id: 'p1', _score: 9.7 },
      { _id: 'p2', _score: 3 },
    ];
    searchConfig = { pinned_resources_mode: 'boost' };
    await build();
  });

  it('1. v1 boost: no gate request; +5 pinned bonus and priority function as today', async () => {
    await run({ coords: SEA }, { rankingVersion: undefined });
    expect(gates()).toHaveLength(0);
    const main = mainRequest();
    expect(pinnedBonus(main)).toBe(true);
    expect(priorityFn(main)).toBe(true);
    expect(gateTier(main)).toBeUndefined();
    expect(JSON.stringify(main)).not.toContain('"boost":10000');
  });

  it('2. v1 top: no gate request; sort leads with pinned then priority', async () => {
    searchConfig = { pinned_resources_mode: 'top' };
    await build();
    await run({ coords: SEA }, { rankingVersion: undefined });
    expect(gates()).toHaveLength(0);
    const main = mainRequest();
    expect(main.sort.slice(0, 2)).toEqual([
      { pinned: 'desc' },
      { priority: 'desc' },
    ]);
    expect(JSON.stringify(main)).not.toContain('"boost":10000');
  });

  it('3. v2 boost with coords: one gate request with the main query distance functions; only the gated pinned service leads', async () => {
    await run({ coords: SEA });
    expect(gates()).toHaveLength(1);
    const gate = gates()[0];
    const fns = gate.query.function_score.functions;
    const gauss = fns.find((f: any) => f.gauss)?.gauss['location.point'];
    expect(gauss.origin).toEqual({ lat: SEA[1], lon: SEA[0] });
    expect(fns.some((f: any) => f.filter?.bool?.must_not)).toBe(true);
    expect(JSON.stringify(gate.query)).not.toContain('"pinned":true');
    // Fusion runs with coords too: the gated id leads the kept set, and the
    // organic query has no scoring clause (every kept doc is pinned).
    const main = mainRequest();
    expect(main.query.pinned.ids[0]).toBe('p1');
    expect(JSON.stringify(main.query)).not.toContain('"pinned":true');
    expect(priorityFn(main)).toBe(false);
    expect(JSON.stringify(main.query)).not.toContain('10000');
    expect(pinnedSortTier(main)).toBe(false);
  });

  it('3b. v2 without coords: the gate request has no distance function', async () => {
    await run();
    expect(JSON.stringify(gates()[0].query)).not.toContain('gauss');
  });

  it('4. v2 top with coords: the gate replaces the pinned sort tiers', async () => {
    searchConfig = { pinned_resources_mode: 'top' };
    await build();
    await run({ coords: SEA });
    expect(gates()).toHaveLength(1);
    const main = mainRequest();
    expect(pinnedSortTier(main)).toBe(false);
    expect(JSON.stringify(main.query)).not.toContain('"pinned":true');
    expect(main.query.pinned.ids[0]).toBe('p1');
  });

  it('5. v2 fused (no coords): the gated id goes first in the fused order, once', async () => {
    await run();
    expect(gates()).toHaveLength(1);
    expect(mainRequest().query.pinned.ids).toEqual(['p1', 'b', 'a', 'c', 'd']);
  });

  describe('one pin slot per service (K-DUPPIN)', () => {
    const rent = (name: string, org: string, id?: string) => ({
      service_id: id,
      service: { name, summary: 'Help with rent' },
      organization: { name: org },
    });

    it('D1. three gated copies of one service take one slot; the next service follows', async () => {
      const same = rent('Rent Assistance', 'St Vincent de Paul District');
      gatePinned = [
        { _id: 'p1', _score: 9.9, _source: same },
        { _id: 'p1b', _score: 9.8, _source: same },
        { _id: 'p1c', _score: 9.7, _source: same },
        { _id: 'p2', _score: 9.6, _source: rent('Eviction Help', 'Legal Aid') },
      ];
      await run({}, { groupBy: 'service' });
      const ids = mainRequest().query.pinned.ids as string[];
      expect(ids.slice(0, 2)).toEqual(['p1', 'p2']);
      expect(ids).not.toContain('p1b');
      expect(ids).not.toContain('p1c');
    });

    it('D1b. a need tab keeps the copy of a pinned service that carries the label weight', async () => {
      const same = rent('Rent Assistance', 'St Vincent de Paul District');
      gatePinned = [
        { _id: 'p1', _score: 9.9, _source: same },
        { _id: 'p1b', _score: 9.8, _source: same },
      ];
      const copy = (_id: string, weight: number) => ({
        _id,
        _source: { ...same, sune_need_weights: { 'N-01': weight } },
      });
      needHits = [copy('p1', 0.5), copy('p1b', 0.95)];
      await run(
        {},
        {
          groupBy: 'service',
          needScores: [{ code: 'N-01', tier: 'tier1', score: 1 }],
          selectedNeeds: ['N-01'],
          memberNeeds: [['N-01']],
          memberStrong: true,
        },
      );
      const ids = mainRequest().query.pinned.ids as string[];
      expect(ids).toContain('p1b');
      expect(ids).not.toContain('p1');
    });

    it('D2. two services with different service ids keep their own slots', async () => {
      gatePinned = [
        { _id: 'p1', _score: 9.9, _source: rent('A', 'Org', 's1') },
        { _id: 'p2', _score: 9.8, _source: rent('B', 'Org', 's2') },
      ];
      await run({}, { groupBy: 'service' });
      expect((mainRequest().query.pinned.ids as string[]).slice(0, 2)).toEqual([
        'p1',
        'p2',
      ]);
    });

    it('D3. without service grouping, two copies of one service still take one pin slot', async () => {
      const same = rent('Rent Assistance', 'St Vincent de Paul District');
      gatePinned = [
        { _id: 'p1', _score: 9.9, _source: same },
        { _id: 'p1b', _score: 9.8, _source: same },
        { _id: 'p2', _score: 9.6, _source: rent('Eviction Help', 'Legal Aid') },
      ];
      await run();
      const ids = mainRequest().query.pinned.ids as string[];
      expect(ids.slice(0, 2)).toEqual(['p1', 'p2']);
      expect(ids).not.toContain('p1b');
    });

    it('D3b. without service grouping, a folded pinned copy that is also a list hit ranks by its own fused score', async () => {
      const same = rent('Rent Assistance', 'St Vincent de Paul District');
      gatePinned = [
        { _id: 'p1', _score: 9.9, _source: same },
        { _id: 'b', _score: 9.8, _source: same },
        { _id: 'p2', _score: 9.6, _source: rent('Eviction Help', 'Legal Aid') },
      ];
      await run();
      expect(mainRequest().query.pinned.ids).toEqual([
        'p1',
        'p2',
        'b',
        'a',
        'c',
        'd',
      ]);
    });
  });

  describe('named pin and gate pin of one service, no service grouping (K-DUPPIN gap)', () => {
    it('D4. a named service and a gated copy of it take one pin slot', async () => {
      searchConfig = {};
      await build();
      const same = {
        service: { name: 'Shelter beds', summary: 'Beds' },
        organization: { name: 'Compass Housing Alliance' },
      };
      gatePinned = [
        { _id: 'p1', _score: 9.9, _source: same },
        { _id: 'p2', _score: 9.6, _source: { service: { name: 'Other' } } },
      ];
      keywordSources = {
        ...KEYWORD_SOURCES,
        a: { ...KEYWORD_SOURCES.a, service: same.service },
      };
      await run({}, { nameWords: ['compass', 'housing'] });
      const ids = mainRequest().query.pinned.ids as string[];
      expect(ids.filter((id) => id === 'a' || id === 'p1')).toHaveLength(1);
    });
  });

  it('5c0. flag false, pin 120 mi away: the pin keeps rank 1 and no distance request is sent', async () => {
    pinLocality = 'false';
    await build();
    pinMeters = 120 * 1609.344;
    await run({ coords: SEA });
    expect(mainRequest().query.pinned.ids).toEqual(['p1', 'b', 'a', 'c', 'd']);
    expect(
      requests.some(
        (r: any) =>
          r.sort &&
          r.query?.bool?.filter?.some?.(
            (f: any) => f.ids?.values?.length === 1 && f.ids.values[0] === 'p1',
          ),
      ),
    ).toBe(false);
  });

  it('5c1. flag unset (default on), pin 120 mi away: it ranks 3rd', async () => {
    pinLocality = undefined;
    await build();
    pinMeters = 120 * 1609.344;
    await run({ coords: SEA });
    expect((mainRequest().query.pinned.ids as string[]).indexOf('p1')).toBe(2);
  });

  it('5c. v2 fused, pin 120 mi away: it ranks 3rd, behind two near results', async () => {
    pinMeters = 120 * 1609.344;
    await run({ coords: SEA });
    const ids = mainRequest().query.pinned.ids as string[];
    expect(ids.indexOf('p1')).toBe(2);
  });

  it('5d. v2 fused, pin 3 mi away: it keeps rank 1', async () => {
    pinMeters = 3 * 1609.344;
    await run({ coords: SEA });
    expect(mainRequest().query.pinned.ids[0]).toBe('p1');
  });

  it('5e. v2 fused, pin distance request fails: the pin keeps rank 1', async () => {
    pinMeters = 'reject';
    await run({ coords: SEA });
    expect(mainRequest().query.pinned.ids[0]).toBe('p1');
  });

  describe('area search pin locality', () => {
    const outline = {
      type: 'Polygon',
      coordinates: [
        [
          [-122.5, 47.2],
          [-122.4, 47.2],
          [-122.4, 47.3],
          [-122.5, 47.3],
          [-122.5, 47.2],
        ],
      ],
    };
    const area = {
      regionIds: ['city:tacoma'],
      distance: 0,
      radiusMatch: 'located',
      unlocated: 'virtual',
      outlines: [outline],
    };

    it('A1. a pin far from the outline ranks 3rd behind two near results', async () => {
      pinPoint = { lat: 49, lon: -122.45 };
      await run({}, { area });
      expect((mainRequest().query.pinned.ids as string[]).indexOf('p1')).toBe(
        2,
      );
    });

    it('A2. a pin inside the outline keeps rank 1', async () => {
      pinPoint = { lat: 47.25, lon: -122.45 };
      await run({}, { area });
      expect(mainRequest().query.pinned.ids[0]).toBe('p1');
    });

    it('A3. the point read fails: the pin keeps rank 1', async () => {
      pinPoint = 'reject';
      await run({}, { area });
      expect(mainRequest().query.pinned.ids[0]).toBe('p1');
    });

    describe('sort=distance with no coords', () => {
      const points = {
        a: { lat: 47.25, lon: -122.45 },
        b: { lat: 49, lon: -122.45 },
        c: { lat: 47.35, lon: -122.45 },
      };
      const sorted = (extra: Record<string, unknown> = {}) => {
        searchConfig = { pinned_resources_mode: 'ignore' };
        return build().then(() =>
          run({ sort: 'distance' }, { area, ...extra }),
        );
      };

      it('S1. orders the kept set by miles from the outline, no point last', async () => {
        docPoints = points;
        await sorted();
        expect(mainRequest().query.pinned.ids).toEqual(['a', 'c', 'b', 'd']);
      });

      it('S4. a browse is ordered by miles; places inside the outline come first at every depth', async () => {
        docPoints = points;
        searchConfig = { pinned_resources_mode: 'ignore' };
        await build();
        await run({ sort: 'distance', query: '' }, { area });
        const nearest = {
          _geo_distance: {
            'location.point': {
              lat: expect.closeTo(47.25),
              lon: expect.closeTo(-122.45),
            },
          },
        };
        const candidates = requests.find((r) => isList(r) && r.sort);
        expect(requests.filter(isList)).toEqual([candidates]);
        expect(candidates.sort.slice(0, 2)).toMatchObject(['_score', nearest]);
        const inside = JSON.stringify({
          geo_shape: {
            'location.point': { shape: outline, relation: 'intersects' },
          },
        });
        expect(JSON.stringify(candidates.query)).toContain(inside);
        expect(JSON.stringify(mainRequest().query.pinned.organic)).toContain(
          inside,
        );
        expect(mainRequest().query.pinned.ids).toEqual(['a', 'c', 'b']);
        expect(mainRequest().sort.slice(0, 2)).toMatchObject([
          '_score',
          nearest,
        ]);
      });

      it('S6. picked needs do not reorder a nearest-first region browse', async () => {
        docPoints = points;
        searchConfig = { pinned_resources_mode: 'ignore' };
        await build();
        await run(
          { sort: 'distance', query: '' },
          {
            area,
            needScores: [
              { code: 'N-FOD-01', tier: 'tier2', score: 1, picked: true },
            ],
            selectedNeeds: ['N-FOD-01'],
          },
        );
        expect(JSON.stringify(requests)).not.toContain('rank_feature');
      });

      it('S5. a browse with no outlines is left as it was', async () => {
        searchConfig = { pinned_resources_mode: 'ignore' };
        await build();
        await run(
          { sort: 'distance', query: '' },
          { area: { ...area, outlines: undefined } },
        );
        expect(requests.filter(isList)).toHaveLength(0);
        expect(mainRequest().query.pinned).toBeUndefined();
        expect(mainRequest().sort[0]).toBe('_score');
        expect(JSON.stringify(mainRequest().sort)).not.toContain('_geo');
      });

      it('S2. the point read fails: relevance order stays', async () => {
        docPoints = 'reject';
        await sorted();
        expect(mainRequest().query.pinned.ids).toEqual(['b', 'a', 'c', 'd']);
      });

      it('S3. no outlines: relevance order and no point read', async () => {
        docPoints = points;
        await sorted({ area: { ...area, outlines: undefined } });
        expect(mainRequest().query.pinned.ids).toEqual(['b', 'a', 'c', 'd']);
      });
    });

    const pointReads = () =>
      requests.filter(
        (r: any) =>
          r.size !== 0 &&
          Array.isArray(r._source) &&
          r._source.includes('location.point'),
      );
    const gatePinnedSource = () =>
      gates()[0].aggs.pinned.aggs.top.top_hits._source;

    it('A5. the gate reads the point: no second read, far pin 3rd', async () => {
      pinPoint = { lat: 49, lon: -122.45 };
      await run({}, { area });
      expect(gatePinnedSource()).toEqual([
        'location.point',
        ...SERVICE_KEY_SOURCE,
      ]);
      expect(pointReads()).toHaveLength(0);
      expect((mainRequest().query.pinned.ids as string[]).indexOf('p1')).toBe(
        2,
      );
    });

    it('A6. without outlines the gate reads the service key only', async () => {
      await run({}, { area: { ...area, outlines: undefined } });
      expect(gatePinnedSource()).toEqual(SERVICE_KEY_SOURCE);
    });

    it('A7. a gated pin with no point is not read again and keeps rank 1', async () => {
      pinPoint = 'reject';
      await run({}, { area });
      expect(pointReads()).toHaveLength(0);
      expect(mainRequest().query.pinned.ids[0]).toBe('p1');
    });

    it('A4. flag off: no point read and the pin keeps rank 1', async () => {
      pinLocality = 'false';
      await build();
      pinPoint = { lat: 49, lon: -122.45 };
      await run({}, { area });
      expect(mainRequest().query.pinned.ids[0]).toBe('p1');
    });
  });

  it('5b. v2 fused, mode top: no pinned sort tier; the gated id leads the fused order', async () => {
    searchConfig = { pinned_resources_mode: 'top' };
    await build();
    await run();
    const main = mainRequest();
    expect(pinnedSortTier(main)).toBe(false);
    expect(main.query.pinned.ids[0]).toBe('p1');
  });

  it('6. v2 ignore: no gate request and no pinned bonus', async () => {
    searchConfig = { pinned_resources_mode: 'ignore' };
    await build();
    await run({ coords: SEA });
    expect(gates()).toHaveLength(0);
    const main = mainRequest();
    expect(JSON.stringify(main.query)).not.toContain('"pinned":true');
    expect(main.query.pinned.ids).not.toContain('p1');
  });

  it('7. v2 browse (empty query): boost and top are one state (care); ignore and an explicit sort drop the tier; v1 is unchanged', async () => {
    const tierSort = [{ pinned: 'desc' }, { priority: 'desc' }];
    const browse = async (
      mode: string,
      extra: Record<string, unknown> = {},
      rankingVersion: string | null = 'v2',
    ) => {
      searchConfig = { pinned_resources_mode: mode };
      await build();
      await run(
        { query: '', coords: SEA, ...extra },
        { rankingVersion: rankingVersion ?? undefined },
      );
      expect(gates()).toHaveLength(0);
      return mainRequest();
    };

    const boost = await browse('boost');
    expect(boost.sort.slice(0, 2)).toEqual(tierSort);
    expect(pinnedBonus(boost)).toBe(false);
    const top = await browse('top');
    expect(top.sort.slice(0, 2)).toEqual(tierSort);
    expect(pinnedBonus(top)).toBe(false);
    expect(top).toEqual(boost);

    const ignore = await browse('ignore');
    expect(pinnedSortTier(ignore)).toBe(false);
    expect(pinnedBonus(ignore)).toBe(false);

    const named = await browse('top', { sort: 'name' });
    expect(pinnedSortTier(named)).toBe(false);
    expect(pinnedBonus(named)).toBe(false);

    const v1 = await browse('boost', {}, null);
    expect(pinnedBonus(v1)).toBe(true);
    expect(pinnedSortTier(v1)).toBe(false);
  });

  it('8. v2 sort name with a query: no gate, no pinned tier, no pinned bonus', async () => {
    searchConfig = { pinned_resources_mode: 'top' };
    await build();
    await run({ sort: 'name', coords: SEA });
    expect(gates()).toHaveLength(0);
    const main = mainRequest();
    expect(pinnedSortTier(main)).toBe(false);
    expect(JSON.stringify(main.query)).not.toContain('"pinned":true');
  });

  it('9. v2 gate request fails: search resolves with no lead and no bonus', async () => {
    gateMode = 'reject';
    await expect(run({ coords: SEA })).resolves.toBeDefined();
    const main = mainRequest();
    expect(main.query.pinned.ids).not.toContain('p1');
    expect(JSON.stringify(main.query)).not.toContain('10000');
  });

  it('10. v2 with relevance_cutoff on: the probe keeps its pinned bonus; the gate sees the cut ids filter', async () => {
    await run({ coords: SEA, relevance_cutoff: 'on' });
    const probe = requests.find((r) => r._source === false && r.size === 21);
    expect(JSON.stringify(probe.query)).toContain('"pinned":true');
    const gateFilter = gates()[0].query.function_score.query.bool
      .filter as any[];
    expect(gateFilter.some((f) => f.ids)).toBe(true);
  });

  describe('name match (nameWords, question rule v1)', () => {
    const named = { nameWords: ['compass', 'housing'] };
    const keywordRequest = () =>
      requests.find((r) => isList(r) && kindOf(r) === 'keyword');
    // Without the gate's own pinned ids (p1, p2).
    const order = () =>
      mainRequest().query.pinned.ids.filter((id: string) => !/^p\d$/.test(id));

    beforeEach(async () => {
      searchConfig = {};
      await build();
    });

    it('N1. no nameWords, or none: the keyword request is the one from before, no claim', async () => {
      for (const extra of [{}, { nameWords: [] }]) {
        requests.length = 0;
        const res = await run({}, extra);
        expect(keywordRequest()._source).toBe(false);
        expect(res).not.toHaveProperty('nameClaim');
        expect(order().slice(0, 3)).toEqual(['b', 'a', 'c']);
      }
    });

    it('N2. v1 (no rankingVersion) ignores nameWords', async () => {
      const res = await run({}, { ...named, rankingVersion: undefined });
      expect(res).not.toHaveProperty('nameClaim');
    });

    it("N3. the named org's services lead in the fused order; no request is added", async () => {
      await run();
      const before = requests.length;
      requests.length = 0;
      const res = await run({}, named);
      expect(requests).toHaveLength(before);
      expect(keywordRequest()._source).toEqual(
        expect.arrayContaining([
          'organization.id',
          'taxonomies.name',
          ...SERVICE_KEY_SOURCE,
        ]),
      );
      expect(order().slice(0, 4)).toEqual(['a', 'c', 'b', 'd']);
      expect(res.nameClaim).toEqual({
        status: 'ok',
        org_ids: ['org-1'],
        veto: null,
        pins: ['a', 'c'],
      });
    });

    it('N4. page 2 reads the same pinned order', async () => {
      await run({ page: 2 }, named);
      const page2 = requests.find((r) => r.query?.pinned);
      expect(
        page2.query.pinned.ids
          .filter((id: string) => !/^p\d$/.test(id))
          .slice(0, 4),
      ).toEqual(['a', 'c', 'b', 'd']);
      expect(page2.from).toBe(25);
    });

    it.each(['distance', 'name'])(
      'N5. sort=%s: the claim holds, the order is not changed',
      async (sort) => {
        const withSortedIds = () =>
          JSON.stringify(mainRequest(), (key, value) =>
            key === 'values' ? [...value].sort() : value,
          );
        await run({ coords: SEA, sort });
        const plain = withSortedIds();
        requests.length = 0;
        const res = await run({ coords: SEA, sort }, named);
        expect(withSortedIds()).toBe(plain);
        expect(res.nameClaim.org_ids).toEqual(['org-1']);
      },
    );

    it.each(['reject', 'timed-out', 'shard-failed'] as const)(
      'N6. keyword list %s: status failed, nothing pinned, the page is still there',
      async (m) => {
        keywordMode = m;
        const res = await run({}, named);
        expect(res.nameClaim).toEqual({
          status: 'failed',
          org_ids: [],
          veto: null,
          pins: [],
        });
        expect(order()[0]).toBe('b');
      },
    );

    it('N8. a word no document holds adds one name clause with one edit; other queries add none', async () => {
      const should = () => keywordRequest().query.bool.should as any[];
      const rarity = (unknown: string[]) =>
        jest.spyOn(service as any, 'getWordRarity').mockResolvedValue({
          words: {},
          splits: [],
          typoClauses: true,
          unknown,
        });
      rarity([]);
      await run({ query: 'worksource' }, { nameWords: ['worksource'] });
      const known = should();
      requests.length = 0;
      rarity([]);
      await run({ query: 'worksource' });
      expect(should()).toEqual(known);
      requests.length = 0;
      rarity(['compas']);
      await run({ query: 'compas housing' }, { nameWords: named.nameWords });
      const added = should().filter(
        (c) =>
          c.multi_match?.fuzziness === 1 &&
          c.multi_match.fields[0] === 'organization.name',
      );
      expect(added).toHaveLength(1);
      requests.length = 0;
      await run({ query: 'compas housing' });
      expect(JSON.stringify(should())).not.toContain('"fuzziness":1');
    });

    it('N9. word rarity failed (null): no name clause (a typo cannot be told)', async () => {
      jest.spyOn(service as any, 'getWordRarity').mockResolvedValue(null);
      await run({ query: 'compas housing' }, named);
      expect(JSON.stringify(keywordRequest())).not.toContain('"fuzziness":1');
    });

    it('N10. a word with 0 documents is unknown, a rare one is not', async () => {
      jest.spyOn(service as any, 'probeWordRarity').mockResolvedValue(
        new Map([
          [
            'compas',
            { entry: { idf: 9, docs: 0, split: null }, complete: true },
          ],
          [
            'housing',
            { entry: { idf: 5, docs: 1, split: null }, complete: true },
          ],
        ]),
      );
      const r = await (service as any).getWordRarity(
        'i',
        't',
        'en',
        'compas housing',
        'p',
      );
      expect(r.unknown).toEqual(['compas']);
      expect(r.typoClauses).toBe(true);
    });

    describe('service name lift (weight 2)', () => {
      const service2 = { nameWords: ['day', 'center'] };
      const pinned = () => mainRequest().query.pinned.ids as string[];

      beforeEach(() => {
        jest.spyOn(service as any, 'getWordRarity').mockResolvedValue({
          words: {},
          splits: [],
          typoClauses: true,
          unknown: [],
        });
      });

      it('L1. the named service rises in the fusion; no claim, no pin, no request', async () => {
        await run();
        const before = requests.length;
        expect(order().slice(0, 4)).toEqual(['b', 'a', 'c', 'd']);
        requests.length = 0;
        const res = await run({}, service2);
        expect(requests).toHaveLength(before);
        expect(order().slice(0, 4)).toEqual(['c', 'b', 'a', 'd']);
        expect(res.nameClaim).toEqual({
          status: 'ok',
          org_ids: [],
          veto: null,
          pins: [],
        });
      });

      it('L2. the name claim reads the order without the lift', async () => {
        const claim = jest.spyOn(nameMatch, 'claimName');
        await run({}, service2);
        expect(claim.mock.calls[0][0].fusedIds).toEqual(['b', 'a', 'c', 'd']);
        claim.mockRestore();
      });

      it('L3. pinned services stay ahead of the lift', async () => {
        await run({ coords: SEA });
        const gate = pinned().filter((id) => /^p\d$/.test(id));
        requests.length = 0;
        await run({ coords: SEA }, service2);
        expect(gate.length).toBeGreaterThan(0);
        expect(pinned().slice(0, gate.length)).toEqual(gate);
      });

      it.each(['reject', 'timed-out', 'shard-failed'] as const)(
        'L4. keyword list %s: no lift, status failed',
        async (m) => {
          keywordMode = m;
          const res = await run({}, service2);
          expect(order()[0]).toBe('b');
          expect(res.nameClaim.status).toBe('failed');
        },
      );

      it('L5. no nameWords, or v1: no lift', async () => {
        await run({ query: 'day center' });
        expect(order().slice(0, 3)).toEqual(['b', 'a', 'c']);
        requests.length = 0;
        await run({}, { ...service2, rankingVersion: undefined });
        expect(JSON.stringify(mainRequest())).not.toContain('["c","b"');
      });
    });
  });
});
