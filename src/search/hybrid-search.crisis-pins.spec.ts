import { runTrackingDegraded } from 'src/common/degraded/degraded-scope';
import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { withDocValueReads } from './testing/doc-value-reads';
import { HybridSearchService } from './hybrid-search.service';
import { TenantConfigService } from '../cms-config/tenant-config.service';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { createMetricsServiceMock } from 'src/metrics/testing/metrics-service.mock';
import { MetricsService } from 'src/metrics/metrics.service';
import { spellAnswer } from './testing/spell-answer';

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

describe('HybridSearchService - v2 crisis pins (ISS-2890)', () => {
  let service: HybridSearchService;
  let requests: any[];
  let fusedList: string[];
  let plainCrisisIds: string[];
  let crisisFails: boolean;
  let restrictAll: boolean;
  let metricsMock: ReturnType<typeof createMetricsServiceMock>;
  let poolList: string[];
  let poolFails: boolean;
  let poolCrisisP: Record<string, unknown>;
  let lineContacts: Record<string, { phone?: string; url?: string }>;
  let poolEmptyWith: string | null;
  let gateHits: { id: string; score: number; service?: string }[];
  let pinnedMode: string;
  let moreInResults: string[];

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
  const reads988 = (r: any) => JSON.stringify(r.query ?? {}).includes('988');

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
        const { ids } = req.query.ids ? req.query : req.query.bool.filter[0];
        return Promise.resolve({
          hits: {
            hits: ids.values.map((id: string) => ({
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
      if (req.suggest || req.aggs?.i) return Promise.resolve(spellAnswer(req));
      if (req.aggs?.df) {
        return Promise.resolve({
          hits: { total: { value: 100 } },
          aggregations: {
            df: {
              buckets: new Proxy({}, { get: () => ({ doc_count: 1 }) }),
            },
          },
        });
      }
      if (
        Array.isArray(req._source) &&
        req._source.includes('phone') &&
        req._source.includes('url')
      ) {
        return Promise.resolve({
          hits: {
            hits: req.query.bool.filter
              .find((f: any) => f.ids)
              .ids.values.map((id: string) => ({
                _id: id,
                _source: lineContacts[id] ?? {},
              })),
          },
        });
      }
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
      if (req.aggs?.pinned && req.size === 0) {
        return Promise.resolve({
          hits: { hits: [] },
          aggregations: {
            pinned: {
              top: {
                hits: {
                  hits: gateHits.map((h) => ({
                    _id: h.id,
                    _score: h.score,
                    ...(h.service && { _source: { service_id: h.service } }),
                  })),
                },
              },
            },
            other: { top: { hits: { hits: [{ _id: 'o', _score: 1 }] } } },
          },
        });
      }
      if (isPoolList(req)) {
        if (poolEmptyWith && JSON.stringify(req.query).includes(poolEmptyWith))
          return Promise.resolve(hitsOf([]));
        if (poolFails) return Promise.reject(new Error('pool down'));
        return Promise.resolve(hitsOf(poolList));
      }
      if (isCrisis(req)) {
        if (crisisFails) return Promise.reject(new Error('crisis down'));
        return Promise.resolve(hitsOf(plainCrisisIds));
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
              ...(moreInResults.includes(id) && {
                matched_queries: ['in_results'],
              }),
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
      const pinnedIds: string[] | undefined = req.query?.pinned?.ids;
      if (req.size === 25 && req.min_score == null && pinnedIds) {
        return Promise.resolve({
          ...mainResponse,
          hits: {
            ...mainResponse.hits,
            hits: [...pinnedIds.slice(0, 3), 'doc-1'].map((id) => ({
              ...mainResponse.hits.hits[0],
              _id: id,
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
              return undefined;
            }),
          },
        },
        {
          provide: TenantConfigService,
          useValue: {
            getFacets: jest.fn().mockResolvedValue([]),
            getSearchConfig: jest.fn(() =>
              Promise.resolve({ pinned_resources_mode: pinnedMode }),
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
    crisisFails = false;
    restrictAll = false;
    poolList = [];
    poolFails = false;
    poolCrisisP = {};
    lineContacts = {};
    poolEmptyWith = null;
    gateHits = [];
    pinnedMode = 'ignore';
    moreInResults = [];
    await build();
  });

  const pool = { cutoff: 0.2, grade: 1 };
  const pins = (extra: Record<string, unknown> = {}) => ({
    count: 3,
    pool,
    ...extra,
  });
  const poolLists = () => requests.filter(isPoolList);
  const idsFilterIn = (r: any) =>
    JSON.stringify(r.query).includes('"ids":{"values"');

  describe('empty pool (a tenant with no crisis labels): development pins', () => {
    it('pins the crisis ids first on a fused v2 search and reports them', async () => {
      const result = await run({ crisisPins: pins() });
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

    it('is not a failure: no crisisPinsFailed, not degraded', async () => {
      const baseline = await runTrackingDegraded(() => run());
      expect(baseline.degraded).toBe(false);
      const tracked = await runTrackingDegraded(() =>
        run({ crisisPins: pins() }),
      );
      expect(tracked.result.crisisPinsFailed).toBeUndefined();
      expect(tracked.degraded).toBe(baseline.degraded);
    });

    it('counts empty_pool once and logs no warning', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      await run({ crisisPins: pins() });
      expect(metricsMock.recordCrisisPool.mock.calls).toEqual([['empty_pool']]);
      expect(
        warn.mock.calls.filter(([m]) => String(m).startsWith('crisis pool')),
      ).toHaveLength(0);
      warn.mockRestore();
    });

    it('sends no 988 query', async () => {
      await run({ crisisPins: pins() });
      expect(requests.some(reads988)).toBe(false);
    });

    it('keeps the search going and reports no pins when the crisis query rejects', async () => {
      crisisFails = true;
      const result = await run({ crisisPins: pins() });
      expect(result.crisisPinned).toBeUndefined();
      expect(result.crisisPinsFailed).toBe(true);
      expect(mainRequest().query.pinned.ids).toEqual(['a', 'b', 'c', 'd']);
    });

    it('sends one crisis query with no abuse-hotline exclusion (no DV switch)', async () => {
      const result = await run({ crisisPins: pins() });
      expect(crisisRequests()).toHaveLength(1);
      expect(JSON.stringify(crisisRequests()[0].query)).not.toContain(
        'must_not',
      );
      expect(result.crisisPinned).toEqual(['x1', 'x2', 'x3']);
    });

    it('a search with no text ranks the pool in its browse order, and nothing failed', async () => {
      poolList = ['a', 'b', 'c', 'd'];
      poolCrisisP = { a: 0.9, b: 0.9, c: 0.9, d: 0.9 };
      const { result, degraded } = await runTrackingDegraded(() =>
        run(
          { crisisPins: pins({ more: 1 }) },
          { query: '', taxonomy: ['RP-1500.1400-800'] },
        ),
      );
      expect(poolLists()).toHaveLength(1);
      expect(result.crisisPinned).toEqual(['a', 'b', 'c']);
      expect(result.crisisMore.map((h: any) => h._id)).toEqual(['d']);
      expect(degraded).toBe(false);
    });

    it('on the unfused path the crisis ids lead the page', async () => {
      const result = await run({ crisisPins: pins() }, { query: '' });
      expect(mainRequest().query.pinned.ids).toEqual(['x1', 'x2', 'x3']);
      expect(mainRequest().sort[0]).toBe('_score');
      expect(result.crisisPinned).toEqual(['x1', 'x2', 'x3']);
    });
  });

  describe('state area (no place on the search)', () => {
    const stateArea = {
      regionIds: ['state:NY'],
      distance: 0,
      radiusMatch: 'located',
      unlocated: 'virtual',
    };
    const regionIdsIn = (req: any) =>
      [...JSON.stringify(req.query).matchAll(/"id":"(state:[A-Z]{2})"/g)].map(
        (m) => m[1],
      );
    const crisisReads = () =>
      requests.filter((r) => isPoolList(r) || isCrisis(r));

    it('limits the pool list to the tenant state outline, by point and by service area', async () => {
      poolList = ['x1', 'x2', 'x3'];
      poolCrisisP = { x1: 0.9, x2: 0.9, x3: 0.9 };
      await run({ crisisPins: pins({ stateArea }) });
      const list = requests.find(isPoolList);
      const query = JSON.stringify(list.query);
      expect(new Set(regionIdsIn(list))).toEqual(new Set(['state:NY']));
      expect(query).toContain('"location.point":{"indexed_shape"');
      expect(query).toContain('"service_area":{"indexed_shape"');
      expect(query).toContain('"location.physical_address.type":"virtual"');
    });

    it('limits the fallback list (empty pool) to the same state outline', async () => {
      await run({ crisisPins: pins({ stateArea }) });
      const list = requests.find(isCrisis);
      expect(new Set(regionIdsIn(list))).toEqual(new Set(['state:NY']));
    });

    it('adds no state outline when the search has a place (no stateArea)', async () => {
      await run({ crisisPins: pins() });
      expect(crisisReads().some((r) => regionIdsIn(r).length > 0)).toBe(false);
    });

    it('a failing state read retries without the state outline and marks the response degraded', async () => {
      const original = (service as any).fetchCrisisPins.bind(service);
      jest
        .spyOn(service as any, 'fetchCrisisPins')
        .mockImplementation(async (args: any) => {
          if (JSON.stringify(args.filters).includes('state:NY')) return null;
          return original(args);
        });
      const tracked = await runTrackingDegraded(() =>
        run({ crisisPins: pins({ stateArea }) }),
      );
      expect(tracked.degraded).toBe(true);
      expect(tracked.result.crisisPinned).toEqual(['x1', 'x2', 'x3']);
    });
  });

  describe('empty state result', () => {
    it('an empty in-state crisis pool fills from the unscoped pass and is not a failed read', async () => {
      const stateArea = {
        regionIds: ['state:NY'],
        distance: 0,
        radiusMatch: 'located',
        unlocated: 'virtual',
      };
      const original = (service as any).fetchCrisisPins.bind(service);
      jest
        .spyOn(service as any, 'fetchCrisisPins')
        .mockImplementation(async (args: any) => {
          if (JSON.stringify(args.filters).includes('state:NY')) return [];
          return original(args);
        });
      const tracked = await runTrackingDegraded(() =>
        run({ crisisPins: pins({ stateArea }) }),
      );
      expect(tracked.degraded).toBe(false);
      expect(tracked.result.crisisPinned).toEqual(['x1', 'x2', 'x3']);
    });
  });

  describe('show more crisis lines', () => {
    beforeEach(() => {
      plainCrisisIds = ['x1', 'x2', 'x3', 'x4', 'x5', 'x6'];
    });

    it('returns the lines after the pins as crisisMore hits, in rank order, and does not pin them', async () => {
      const result = await run({ crisisPins: pins({ more: 2 }) });
      expect(result.crisisPinned).toEqual(['x1', 'x2', 'x3']);
      expect(result.crisisMore.map((h: any) => h._id)).toEqual(['x4', 'x5']);
      expect(mainRequest().query.pinned.ids.slice(0, 4)).toEqual([
        'x1',
        'x2',
        'x3',
        'a',
      ]);
    });

    it.each(['relevance', 'name', 'organization', 'distance'])(
      'a search with no text takes the same crisis services when sorted by %s',
      async (sort) => {
        pinnedMode = 'top';
        poolList = ['a', 'b', 'c'];
        poolCrisisP = { a: 0.9, b: 0.9, c: 0.9 };
        const place = { query: '', coords: [-122, 47] };
        await run({ crisisPins: pins() }, place);
        await run({ crisisPins: pins() }, { ...place, sort });
        expect(poolLists()).toHaveLength(2);
        const [unsorted, sorted] = poolLists();
        expect(unsorted.sort).toEqual([
          { pinned: 'desc' },
          { priority: 'desc' },
          expect.objectContaining({ _geo_distance: expect.anything() }),
          expect.anything(),
        ]);
        expect(sorted).toEqual(unsorted);
      },
    );

    describe('in_results', () => {
      const moreRead = () =>
        requests.find((r) =>
          JSON.stringify(r.query ?? {}).includes('"_name":"in_results"'),
        );
      const listedIds = () =>
        moreRead().query.bool.should[0].bool.should[0].ids.values;

      it('names the lines whose service the kept set holds', async () => {
        fusedList = ['a', 'x5', 'b'];
        await run({ crisisPins: pins({ more: 2 }) });
        expect(moreRead().query.bool.filter).toEqual([
          { ids: { values: ['x4', 'x5'] } },
        ]);
        expect(listedIds()).toEqual(['x5']);
      });

      it('also asks the query of the list, which holds what no kept set names', async () => {
        await run({ crisisPins: pins({ more: 2 }) }, { query: '' });
        expect(moreRead().query.bool.should[0].bool.should[1]).toEqual(
          mainRequest().query,
        );
      });

      it('is what Elasticsearch matched for each line', async () => {
        moreInResults = ['x5'];
        const result = await run({ crisisPins: pins({ more: 2 }) });
        expect(
          result.crisisMore.map((h: any) => [h._id, h.in_results]),
        ).toEqual([
          ['x4', false],
          ['x5', true],
        ]);
      });
    });

    it('gives the extra lines a map pin', async () => {
      await run({ crisisPins: pins({ more: 2 }), withPins: true });
      const pinsRead = requests.find(
        (r) => r.size > 1000 && r.query?.bool?.must,
      );
      expect(pinsRead.query.bool.must[0].pinned.ids).toEqual([
        'x1',
        'x2',
        'x3',
        'x4',
        'x5',
      ]);
    });

    it('gives the extra lines a map pin beside a list that is known in full', async () => {
      await run(
        { crisisPins: pins({ more: 2 }), list: 'all', withPins: true },
        { relevance_cutoff: 'on' },
      );
      const pinsRead = requests.find(
        (r) => r.track_total_hits && r.query?.bool?.filter?.[0]?.exists,
      );
      const [{ bool: within }] = pinsRead.query.bool.must;
      const [inList, beside] = within.should;
      expect(inList.bool.filter.at(-1).ids.values).toEqual(
        expect.arrayContaining(['x4', 'x5']),
      );
      expect(beside.ids.values).toEqual(['x1', 'x2', 'x3', 'x4', 'x5']);
    });

    it('returns no crisisMore when the request asks for none', async () => {
      const result = await run({ crisisPins: pins() });
      expect(result.crisisMore).toBeUndefined();
    });

    it('returns no crisisMore when the crisis search finds no extra line', async () => {
      plainCrisisIds = ['x1', 'x2', 'x3'];
      const result = await run({ crisisPins: pins({ more: 7 }) });
      expect(result.crisisPinned).toEqual(['x1', 'x2', 'x3']);
      expect(result.crisisMore).toBeUndefined();
    });

    it('returns no crisisMore and keeps the search when the crisis query rejects', async () => {
      crisisFails = true;
      const result = await run({ crisisPins: pins({ more: 7 }) });
      expect(result.crisisMore).toBeUndefined();
      expect(result.crisisPinsFailed).toBe(true);
    });

    it('lists a crisis line once: a record that shares a phone or website with a kept line leaves the pins and the more list', async () => {
      plainCrisisIds = ['x1', 'x2', 'x3', 'x4', 'x5', 'x6'];
      lineContacts = {
        x1: { phone: '1-800-273-8255', url: 'https://one.org/line' },
        x2: { phone: '(800) 273-8255' },
        x3: { phone: '555-000-1111', url: 'https://www.one.org/line/' },
        x4: { phone: '555-000-2222' },
        x5: { phone: '555-000-2222' },
        x6: { phone: '555-000-3333' },
      };
      const result = await run({ crisisPins: pins({ more: 2 }) });
      expect(result.crisisPinned).toEqual(['x1', 'x4', 'x6']);
      expect(result.crisisMore).toBeUndefined();
    });

    it('keeps every line when the records carry no phone or website', async () => {
      const result = await run({ crisisPins: pins({ more: 2 }) });
      expect(result.crisisPinned).toEqual(['x1', 'x2', 'x3']);
    });

    it('takes the graded pool order for the extra lines too', async () => {
      poolList = ['a', 'b', 'c', 'd'];
      poolCrisisP = { a: 0.5, b: 0.9, c: 0.1, d: 0.8 };
      const result = await run({ crisisPins: pins({ more: 2 }) });
      expect(result.crisisPinned).toEqual(['b', 'd', 'a']);
      expect(result.crisisMore.map((h: any) => h._id)).toEqual(['c']);
    });
  });

  describe('crisis search judges (plan section 8 item 2-3)', () => {
    const point = { coords: [-122.3, 47.6], distance: 5 };
    const served = '"relation":"contains"';
    beforeEach(() => {
      poolList = ['a', 'b', 'c', 'd'];
      poolCrisisP = { a: 0.5, b: 0.9, c: 0.1, d: 0.8 };
    });

    it('serves by area, not radius: the pool lists carry the served clause (area contains the point, or no area) and no radius filter', async () => {
      await run({ crisisPins: pins() }, point);
      expect(poolLists().length).toBeGreaterThan(0);
      for (const r of poolLists()) {
        const q = JSON.stringify(r.query);
        expect(q).toContain(served);
        expect(q).toContain('"must_not":{"exists":{"field":"service_area"}}');
        expect(q).not.toContain('geo_distance');
        expect(q).not.toContain('"location.point"');
      }
    });

    it('sends no served clause when the person gives no point', async () => {
      await run({ crisisPins: pins() });
      for (const r of poolLists()) {
        expect(JSON.stringify(r.query)).not.toContain(served);
      }
    });

    it('runs the pool once more without the served clause when it leaves nothing', async () => {
      poolEmptyWith = served;
      const result = await run({ crisisPins: pins() }, point);
      expect(result.crisisPinned).toEqual(['b', 'd', 'a']);
      expect(
        poolLists().some((r) => !JSON.stringify(r.query).includes(served)),
      ).toBe(true);
    });

    it('applies the eligibility demote to the crisis pool lists', async () => {
      poolList = ['p1', 'p2'];
      poolCrisisP = { p1: 0.9, p2: 0.8 };
      await run({
        crisisPins: pins(),
        needScores: [{ code: 'N-FOD-01', tier: 'tier2', score: 0.98 }],
        eligibility: { values: [] },
      });
      const reads = requests.filter((r) =>
        JSON.stringify(r._source ?? '').includes('elig_restrictions'),
      );
      expect(reads.some((r) => JSON.stringify(r.query).includes('"p1"'))).toBe(
        true,
      );
    });

    it('lifts a tenant-pinned crisis service that passes the gate on the crisis search', async () => {
      pinnedMode = 'top';
      gateHits = [{ id: 'g1', score: 5 }];
      const result = await run({ crisisPins: pins() });
      expect(result.crisisPinned).toEqual(['g1', 'b', 'd']);
      const gateReads = requests.filter((r) => r.aggs?.pinned);
      expect(
        gateReads.some((r) => JSON.stringify(r.query).includes('crisis_p')),
      ).toBe(true);
    });

    it.each(['service', 'location'])(
      'gives a pinned service with two locations one crisis pin, one row per %s',
      async (groupBy) => {
        pinnedMode = 'top';
        gateHits = [
          { id: 'g1', score: 5, service: 'g' },
          { id: 'g2', score: 5, service: 'g' },
        ];
        const result = await run({ crisisPins: pins({ more: 7 }), groupBy });
        expect(result.crisisPinned).toEqual(['g1', 'b', 'd']);
        expect(result.crisisMore.map((h: any) => h._id)).toEqual(['a', 'c']);
      },
    );

    it.each([
      ['relevance', {}],
      ['name', {}],
      ['organization', {}],
      ['distance', { coords: [-122, 47] }],
    ])(
      'lifts the same pinned crisis service when sorted by %s, on page 1 and 2',
      async (sort, place) => {
        pinnedMode = 'top';
        gateHits = [{ id: 'g1', score: 5 }];
        for (const page of [1, 2]) {
          const result = await run(
            { crisisPins: pins() },
            { sort, page, ...place },
          );
          expect(result.crisisPinned).toEqual(['g1', 'b', 'd']);
        }
      },
    );

    it.each(['service', 'location'])(
      'folds the crisis search the same way under every sort, one row per %s',
      async (groupBy) => {
        const pool = jest.spyOn(service as any, 'fetchCrisisPool');
        const folds = [];
        for (const sort of ['relevance', 'name', 'organization', 'distance']) {
          await run({ crisisPins: pins(), groupBy }, { sort });
          folds.push((pool.mock.lastCall![0] as any).dedupe);
        }
        expect(new Set(folds)).toEqual(new Set([groupBy === 'service']));
      },
    );

    it('keeps the crisis gate at 0.85 of the top score, with no distance', async () => {
      pinnedMode = 'top';
      gateHits = [{ id: 'g1', score: 0.9 }];
      const result = await run({ crisisPins: pins() });
      expect(result.crisisPinned).toEqual(['g1', 'b', 'd']);
      const crisisGate = requests.find(
        (r) => r.aggs?.pinned && JSON.stringify(r.query).includes('crisis_p'),
      );
      expect(JSON.stringify(crisisGate.query)).not.toContain('gauss');
    });

    it('sets the main fusion flag from the crisis request, not from its result', async () => {
      poolList = [];
      plainCrisisIds = [];
      const fusionPlanFor = jest.fn();
      const result = await run({ crisisPins: pins(), fusionPlanFor });
      expect(result.crisisPinned).toBeUndefined();
      expect(fusionPlanFor).toHaveBeenCalledWith(expect.anything(), true);
    });

    it('sets the flag false when no crisis search is requested', async () => {
      const fusionPlanFor = jest.fn();
      await run({ fusionPlanFor });
      expect(fusionPlanFor).toHaveBeenCalledWith(expect.anything(), false);
    });
  });

  describe('no crisis option', () => {
    it('sends no crisis query and returns no crisisPinned', async () => {
      const result = await run();
      expect(crisisRequests()).toHaveLength(0);
      expect(poolLists()).toHaveLength(0);
      expect(requests.some(isPoolRead)).toBe(false);
      expect(result.crisisPinned).toBeUndefined();
      expect(result.crisisPinsFailed).toBeUndefined();
      expect(metricsMock.recordCrisisPool).not.toHaveBeenCalled();
      expect(mainRequest().query.pinned.ids).toEqual(['a', 'b', 'c', 'd']);
    });
  });

  describe('graded crisis pool', () => {
    beforeEach(() => {
      poolList = ['a', 'b', 'c', 'd'];
      poolCrisisP = { a: 0.5, b: 0.9, c: 0.1, d: 0.8 };
    });

    it('pins the top 3 graded ids and reads no 988 record', async () => {
      const result = await run({ crisisPins: pins() });
      expect(result.crisisPinned).toEqual(['b', 'd', 'a']);
      expect(requests.some(reads988)).toBe(false);
      expect(mainRequest().query.pinned.ids.slice(0, 3)).toEqual([
        'b',
        'd',
        'a',
      ]);
    });

    it('never demotes a crisis pin when every other service is restricted and unmet', async () => {
      restrictAll = true;
      const result = await run({
        crisisPins: pins(),
        needScores: [{ code: 'N-FOD-01', tier: 'tier2', score: 0.98 }],
        eligibility: { values: [] },
      });
      expect(
        requests.some((r) =>
          JSON.stringify(r._source ?? '').includes('elig_restrictions'),
        ),
      ).toBe(true);
      expect(mainRequest().query.pinned.ids.slice(0, 3)).toEqual([
        'b',
        'd',
        'a',
      ]);
      expect(result.crisisPinned).toEqual(['b', 'd', 'a']);
    });

    it('grades by fused x crisis_p on the default group_by=service request', async () => {
      const grouped = await service.searchHybrid({
        headers,
        query: baseQuery,
        rankingVersion: 'v2',
        groupBy: 'service',
        crisisPins: pins(),
      } as any);
      expect(grouped.crisisPinned).toEqual(['b', 'd', 'a']);
      expect(mainRequest().query.pinned.ids.slice(0, 3)).toEqual([
        'b',
        'd',
        'a',
      ]);
    });

    it.each([[undefined], ['service' as const]])(
      'the unpinned tail keeps its fused order whatever crisis_p says (groupBy %s)',
      async (groupBy) => {
        fusedList = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
        poolList = [...fusedList];
        poolCrisisP = {
          a: 0.31,
          b: 0.4,
          c: 0.5,
          d: 0.6,
          e: 0.7,
          f: 0.8,
          g: 0.9,
          h: 0.95,
        };
        const result = await service.searchHybrid({
          headers,
          query: baseQuery,
          rankingVersion: 'v2',
          groupBy,
          crisisPins: pins(),
        } as any);
        const pinned = result.crisisPinned as string[];
        expect(pinned).toHaveLength(3);
        const tail = mainRequest().query.pinned.ids.slice(3);
        expect(tail).toEqual(fusedList.filter((id) => !pinned.includes(id)));
      },
    );

    it('sends the pool lists with the crisis_p range filter and no relevance-cutoff ids filter', async () => {
      jest.spyOn(service as any, 'probeRelevanceCutoff').mockResolvedValue({
        keptIds: ['k1', 'k2'],
        cutoff: {},
      });
      await run(
        {
          crisisPins: pins({ pool: { cutoff: 0.3, grade: 1 } }),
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
    });

    it('counts graded', async () => {
      await run({ crisisPins: pins() });
      expect(metricsMock.recordCrisisPool.mock.calls).toEqual([['graded']]);
    });

    it('sends no taxonomy-pin query when the pool has hits', async () => {
      await run({ crisisPins: pins() });
      expect(crisisRequests()).toHaveLength(0);
    });

    it('a pool list that throws falls back to the development pins and marks the answer degraded', async () => {
      poolFails = true;
      const tracked = await runTrackingDegraded(() =>
        run({ crisisPins: pins() }),
      );
      expect(tracked.result.crisisPinsFailed).toBeUndefined();
      expect(tracked.result.crisisPinned).toEqual(['x1', 'x2', 'x3']);
      expect(tracked.degraded).toBe(true);
      expect(metricsMock.recordCrisisPool.mock.calls).toEqual([['error']]);
    });

    it('a pool failure and a failed development read report the pins as failed', async () => {
      poolFails = true;
      crisisFails = true;
      const result = await run({ crisisPins: pins() });
      expect(result.crisisPinned).toBeUndefined();
      expect(result.crisisPinsFailed).toBe(true);
    });

    it('a complete pool read does not mark the answer degraded', async () => {
      const tracked = await runTrackingDegraded(() =>
        run({ crisisPins: pins() }),
      );
      expect(tracked.degraded).toBe(false);
    });

    it('a failed crisis_p read falls back to the development pins and marks the answer degraded', async () => {
      const searchSpy = jest.spyOn(
        (service as any).elasticsearchService,
        'search',
      );
      const original = searchSpy.getMockImplementation();
      searchSpy.mockImplementation(async (req: any) => {
        if (isPoolRead(req)) throw new Error('read down');
        return (original as any)(req);
      });
      const tracked = await runTrackingDegraded(() =>
        run({ crisisPins: pins() }),
      );
      expect(tracked.result.crisisPinsFailed).toBeUndefined();
      expect(tracked.result.crisisPinned).toEqual(['x1', 'x2', 'x3']);
      expect(tracked.degraded).toBe(true);
    });

    it('a partial crisis_p read marks the answer degraded', async () => {
      const searchSpy = jest.spyOn(
        (service as any).elasticsearchService,
        'search',
      );
      const original = searchSpy.getMockImplementation();
      searchSpy.mockImplementation(async (req: any) => {
        const res = await (original as any)?.(req);
        if (isPoolRead(req)) {
          return { hits: { hits: res.hits.hits.slice(1) } };
        }
        return res;
      });
      const tracked = await runTrackingDegraded(() =>
        run({ crisisPins: pins() }),
      );
      expect(tracked.degraded).toBe(true);
    });

    it('a document the crisis_p read did not return is not pinned, not ranked as 1', async () => {
      const normal = await run({ crisisPins: pins() });
      const unread = normal.crisisPinned![0];
      const searchSpy = jest.spyOn(
        (service as any).elasticsearchService,
        'search',
      );
      const original = searchSpy.getMockImplementation();
      searchSpy.mockImplementation(async (req: any) => {
        const res = await (original as any)?.(req);
        if (isPoolRead(req)) {
          return {
            hits: { hits: res.hits.hits.filter((h: any) => h._id !== unread) },
          };
        }
        return res;
      });
      const result = await run({ crisisPins: pins() });
      expect(result.crisisPinned).not.toContain(unread);
      expect(result.crisisPinned?.length).toBeGreaterThan(0);
    });

    it('a document with no crisis_p counts as 1 and keeps its fused place', async () => {
      poolCrisisP = { n1: 0.9, a: 0.5, b: undefined, c: 0.1, d: 0.8 };
      const result = await run({ crisisPins: pins() });
      expect(result.crisisPinned).toContain('b');
    });

    it('tags each pinned hit crisis_pin: true and leaves every other hit without the key', async () => {
      const result = await run({ crisisPins: pins() });
      const hits: any[] = result.search.hits.hits;
      const pinned = hits
        .filter((h) => h.crisis_pin === true)
        .map((h) => h._id);
      expect(pinned.sort()).toEqual([...result.crisisPinned].sort());
      expect(pinned.length).toBeGreaterThan(0);
      for (const hit of hits.filter((h) => !pinned.includes(h._id))) {
        expect('crisis_pin' in hit).toBe(false);
      }
    });

    it('all-invalid crisis_p counts as error, falls back to the development pins and is not degraded', async () => {
      poolCrisisP = { a: 'high', b: -1, c: 7, d: Number.NaN };
      plainCrisisIds = ['x1', 'x2', 'x3'];
      const tracked = await runTrackingDegraded(() =>
        run({ crisisPins: pins() }),
      );
      expect(metricsMock.recordCrisisPool.mock.calls).toEqual([['error']]);
      expect(tracked.result.crisisPinned).toEqual(['x1', 'x2', 'x3']);
      expect(tracked.degraded).toBe(false);
    });

    it('an empty pool falls back to the development pins and keeps every id, 988 records included', async () => {
      poolList = [];
      plainCrisisIds = ['n1', 'x1', 'x2', 'x3', 'x4'];
      const result = await run({ crisisPins: pins() });
      expect(result.crisisPinned).toEqual(['n1', 'x1', 'x2']);
      expect(metricsMock.recordCrisisPool.mock.calls).toEqual([['empty_pool']]);
    });
  });

  it('mirror of the dagster writer: search_label_fields(LABELLED) from test_search_labels_fields.py is read as a pool and never leaves in a response', async () => {
    const dagsterFields = {
      elig_status: 'labelled',
      elig_restrictions: ['E-VET-01 | E-VET'],
      elig_version: 'v1.p1.l.abcd1234',
      crisis_p: 0.42,
    };
    poolList = ['a', 'b'];
    poolCrisisP = { a: dagsterFields.crisis_p, b: 0.1 };
    const result = await run({ crisisPins: pins() });
    expect(result.crisisPinned).toEqual(['a', 'b']);
    const text = JSON.stringify(result);
    for (const name of Object.keys(dagsterFields)) {
      expect(text).not.toContain(`"${name}"`);
    }
  });

  it('a search with no crisis option never tags a hit crisis_pin', async () => {
    const result = await run({}, {});
    expect(JSON.stringify(result.search.hits.hits)).not.toContain('crisis_pin');
  });

  it('a v1 search never tags a hit crisis_pin, even with the crisis option sent', async () => {
    const result = await service.searchHybrid({
      headers,
      query: { ...baseQuery },
      rankingVersion: 'v1',
      crisisPins: pins(),
    } as any);
    expect(JSON.stringify(result)).not.toContain('crisis_pin');
  });

  it('a v2 answer carries no crisis_*, elig_* or sune_* key on any hit', async () => {
    const result = await run({ crisisPins: pins() });
    const text = JSON.stringify(result);
    expect(text).toContain('"name"');
    for (const name of Object.keys(privateLabels)) {
      expect(text).not.toContain(`"${name}"`);
    }
  });
});
