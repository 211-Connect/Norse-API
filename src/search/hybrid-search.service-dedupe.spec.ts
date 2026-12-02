import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { HybridSearchService } from './hybrid-search.service';
import { SERVICE_KEY_SOURCE } from './internal/ranking/service-dedupe';
import * as degradedScope from 'src/common/degraded/degraded-scope';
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

type Doc = { service?: string; meters?: number; content?: string };

const DOCS: Record<string, Doc> = {
  a: { service: 'S', meters: 9000 },
  b: { service: 'S', meters: 100 },
  c: { service: 'T', meters: 5000 },
  c1: { service: 'S', meters: 300 },
  c2: { service: 'S', meters: 400 },
  x: { service: 'U', meters: 7000 },
  solo: {},
  w1: { content: 'food', meters: 8000 },
  w2: { content: 'food', meters: 200 },
  w3: { content: 'rent', meters: 100 },
};
const DEFAULT_UNIVERSE = ['a', 'b', 'c', 'x', 'solo'];

const COORDS = [-87.6, 41.9];

describe('HybridSearchService - service dedupe (V2_SERVICE_DEDUPE)', () => {
  let service: HybridSearchService;
  let requests: any[];
  let dedupeFlag: string | undefined;
  let keyword: string[];
  let vector: string[];
  let crisis: string[];
  let universe: string[];
  let copiesMode: 'ok' | 'reject' | 'miss-key' | 'truncated';
  let warn: jest.SpyInstance;

  const sourceOf = (id: string, withKey: boolean) =>
    withKey && DOCS[id]?.content
      ? {
          service_id: `own-${id}`,
          service: { name: 'Food Help' },
          organization: { name: `Org of ${DOCS[id].content} in Town ${id}` },
          summary: `Summary ${DOCS[id].content}`,
        }
      : withKey && DOCS[id]?.service
        ? { service_id: DOCS[id].service }
        : {};
  const isCopies = (r: any) => r.size === 1000;
  const isProximity = (r: any) =>
    r._source === false &&
    Array.isArray(r.sort) &&
    r.query?.bool?.filter?.some?.((f: any) => f.ids);
  const isCount = (r: any) => r.size === 0 && r.aggs?.need_counts;
  const isCrisis = (r: any) =>
    r.size === 100 && JSON.stringify(r.query).includes('"RP-1500"');
  const isList = (r: any) =>
    r.size === 100 &&
    !Array.isArray(r.sort) &&
    !isCrisis(r) &&
    (r._source === false ||
      Array.isArray(r._source) ||
      Array.isArray(r._source?.includes));
  const kindOf = (r: any) =>
    r.query.script_score
      ? r.query.script_score.query.bool.should
        ? 'taxonomy'
        : 'vector'
      : 'keyword';
  const mainRequest = () => requests.find((r) => r.size === 25);
  const mainIds = () => {
    const r = mainRequest();
    const filter = r.query.pinned
      ? r.query.pinned.organic.bool.filter
      : r.query.bool.filter;
    return filter.find((f: any) => f.ids).ids.values as string[];
  };
  const pinnedIds = () => mainRequest().query.pinned.ids as string[];

  const distanceOf = (id: string) => DOCS[id]?.meters ?? 1e13;

  const build = async () => {
    requests = [];
    const esSearch = jest.fn((req: any) => {
      if (req.index === 'hybrid_taxonomies') {
        return Promise.resolve(taxonomyResponse);
      }
      requests.push(req);
      const withKey = Array.isArray(req._source)
        ? req._source.includes('service_id')
        : Array.isArray(req._source?.includes) &&
          req._source.includes.includes('service_id');

      if (isCopies(req)) {
        if (copiesMode === 'reject') {
          return Promise.reject(new Error('copies down'));
        }
        const filter = req.query.bool.filter;
        const wanted: string[] = filter[filter.length - 1].ids.values;
        const geo = req.sort?.[0]?._geo_distance !== undefined;
        const ids = universe.filter((id) => {
          const key = DOCS[id].service ?? id;
          if (copiesMode === 'miss-key' && key === 'T') return false;
          return wanted.includes(id);
        });
        if (geo) ids.sort((p, q) => distanceOf(p) - distanceOf(q));
        return Promise.resolve({
          hits: {
            total: {
              value: ids.length + (copiesMode === 'truncated' ? 1 : 0),
              relation: 'eq',
            },
            hits: ids.map((id) => ({
              _id: id,
              _source: sourceOf(id, true),
              ...(geo && { sort: [distanceOf(id)] }),
            })),
          },
        });
      }
      if (isProximity(req)) {
        const pool: string[] = req.query.bool.filter.find((f: any) => f.ids).ids
          .values;
        return Promise.resolve({
          hits: {
            hits: [...pool]
              .sort((p, q) => distanceOf(p) - distanceOf(q))
              .map((id) => ({ _id: id, sort: [distanceOf(id)] })),
          },
        });
      }
      if (isCrisis(req)) {
        return Promise.resolve({
          hits: {
            hits: crisis.map((id) => ({
              _id: id,
              ...(withKey && { _source: sourceOf(id, true) }),
            })),
          },
        });
      }
      if (isList(req)) {
        const kind = kindOf(req);
        const ids =
          kind === 'keyword' ? keyword : kind === 'vector' ? vector : [];
        return Promise.resolve({
          hits: {
            hits: ids.map((id, i) => ({
              _id: id,
              ...(i === 0 && { _score: 5 }),
              ...(withKey && { _source: sourceOf(id, true) }),
            })),
          },
        });
      }
      if (isCount(req)) {
        return Promise.resolve({
          hits: { hits: [] },
          aggregations: { need_counts: { buckets: [] } },
        });
      }
      if (req.size === 25) {
        const ids: string[] = req.query.pinned
          ? req.query.pinned.ids
          : req.query.bool.filter.find((f: any) => f.ids).ids.values;
        return Promise.resolve({
          took: 1,
          timed_out: false,
          _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
          hits: {
            total: { value: ids.length, relation: 'eq' },
            hits: ids.map((id) => ({
              _index: 'hybrid_search_resources_en',
              _id: id,
              _score: 1,
              sort: [1.7e38],
              _source: { name: id, ...sourceOf(id, true), facets: {} },
            })),
          },
          aggregations: {},
        });
      }
      return Promise.resolve({
        took: 1,
        timed_out: false,
        _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
        hits: { total: { value: 0, relation: 'eq' }, hits: [] },
        aggregations: {},
      });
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
              if (key === 'V2_SERVICE_DEDUPE') return dedupeFlag;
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
    warn = jest
      .spyOn((service as any).logger, 'warn')
      .mockImplementation(() => undefined);
  };

  const baseQuery = {
    query: 'food shelf',
    page: 1,
    limit: 25,
    filters: {},
    distance: 0,
    taxonomy: [] as string[],
  } as any;

  const options = (
    queryOverrides: Record<string, unknown> = {},
    extra: Record<string, unknown> = {},
  ) =>
    ({
      headers,
      query: { ...baseQuery, ...queryOverrides },
      rankingVersion: 'v2',
      groupBy: 'service',
      ...extra,
    }) as any;
  const run = (
    queryOverrides: Record<string, unknown> = {},
    extra: Record<string, unknown> = {},
  ): Promise<any> => service.searchHybrid(options(queryOverrides, extra));

  beforeEach(async () => {
    dedupeFlag = 'true';
    keyword = ['a', 'b', 'c'];
    vector = ['a', 'b'];
    crisis = [];
    universe = DEFAULT_UNIVERSE;
    copiesMode = 'ok';
    await build();
  });

  describe('gate off', () => {
    beforeEach(async () => {
      dedupeFlag = undefined;
      await build();
    });

    it.each([undefined, 'false', 'no'])(
      "sends today's requests with the flag %s",
      async (flag) => {
        dedupeFlag = flag;
        const response = await run({ coords: COORDS });

        const lists = requests.filter(isList);
        expect(lists.length).toBeGreaterThanOrEqual(2);
        for (const list of lists) {
          expect(list._source).toBe(false);
        }
        expect(requests.some(isCopies)).toBe(false);
        expect(JSON.stringify(requests)).not.toContain('service_id');
        expect(mainIds()).toEqual(['a', 'b', 'c']);
        expect(
          response.search.hits.hits.every((h: any) => !('also_at_count' in h)),
        ).toBe(true);
      },
    );

    it('keeps the name list source as it is today', async () => {
      await run({}, { nameWords: ['shelter'] });

      const named = requests.filter(
        (r) => isList(r) && Array.isArray(r._source),
      );
      expect(named).toHaveLength(1);
      expect(named[0]._source).not.toContain('service_id');
    });
  });

  describe('group_by gate', () => {
    it.each([undefined, 'location'])(
      'does not group with the flag on and group_by %s',
      async (groupBy) => {
        const response = await run({ coords: COORDS }, { groupBy });

        expect(requests.some(isCopies)).toBe(false);
        expect(JSON.stringify(requests)).not.toContain('service_id');
        expect(mainIds()).toEqual(['a', 'b', 'c']);
        expect(response.groupedBy).toBeUndefined();
        expect(
          response.search.hits.hits.every((h: any) => !('also_at_count' in h)),
        ).toBe(true);
      },
    );

    it('groups with the flag on and group_by service, and says so', async () => {
      const response = await run({ coords: COORDS });

      expect(requests.some(isCopies)).toBe(true);
      expect(response.groupedBy).toBe('service');
    });

    it('does not group with the flag off, whatever group_by says', async () => {
      dedupeFlag = undefined;
      await build();
      const response = await run({ coords: COORDS });

      expect(requests.some(isCopies)).toBe(false);
      expect(response.groupedBy).toBeUndefined();
    });
  });

  describe('gate on', () => {
    it('adds service_id to every list source', async () => {
      await run({ coords: COORDS });

      const lists = requests.filter(isList);
      expect(lists.length).toBeGreaterThanOrEqual(2);
      for (const list of lists) {
        expect(list._source).toEqual(SERVICE_KEY_SOURCE);
      }
    });

    it('with coords shows the nearest copy and counts the others', async () => {
      const response = await run({ coords: COORDS });

      expect(mainIds()).toEqual(['b', 'c']);
      expect(pinnedIds()).toEqual(['b', 'c']);
      const hits = response.search.hits.hits;
      expect(hits.map((h: any) => h.also_at_count)).toEqual([1, 0]);
      expect(response.search.hits.total.value).toBe(2);
      const copies = requests.filter(isCopies);
      expect(copies).toHaveLength(1);
      expect(copies[0]._source).toEqual(SERVICE_KEY_SOURCE);
      expect(copies[0].track_total_hits).toBe(true);
      expect(copies[0].sort[0]._geo_distance).toBeDefined();
    });

    it('without coords shows the best fused copy', async () => {
      const response = await run();

      expect(mainIds()).toEqual(['a', 'c']);
      const copies = requests.filter(isCopies);
      expect(copies[0].sort).toEqual(['_doc']);
      expect(
        response.search.hits.hits.map((h: any) => h.also_at_count),
      ).toEqual([1, 0]);
    });

    it('folds docs with different service ids that share name, org and summary', async () => {
      universe = ['w1', 'w2', 'w3'];
      keyword = ['w1', 'w3', 'w2'];
      vector = ['w1'];
      const response = await run({ coords: COORDS });

      expect(mainIds()).toEqual(['w2', 'w3']);
      expect(
        response.search.hits.hits.map((h: any) => h.also_at_count),
      ).toEqual([1, 0]);
    });

    it('does not count a copy outside the fetched lists', async () => {
      universe = ['w1', 'w2'];
      keyword = ['w1'];
      vector = ['w1'];
      const response = await run({ coords: COORDS });

      expect(mainIds()).toEqual(['w1']);
      expect(response.search.hits.hits[0].also_at_count).toBe(0);
    });

    it('uses a service id for a doc with no service_id', async () => {
      keyword = ['solo', 'a'];
      vector = ['solo'];
      await run();

      expect(mainIds()).toEqual(['solo', 'a']);
    });

    it('marks the answer degraded when the copies read fails and not otherwise', async () => {
      const noted = jest.spyOn(degradedScope, 'noteDegraded');
      await run({ coords: COORDS });
      const okCalls = noted.mock.calls.length;
      noted.mockClear();
      copiesMode = 'reject';
      await run({ coords: COORDS });

      expect(noted.mock.calls.length).toBe(okCalls + 1);
      noted.mockRestore();
    });

    it('falls back to seen copies when the copies request rejects', async () => {
      copiesMode = 'reject';
      const response = await run({ coords: COORDS });

      expect(mainIds()).toEqual(['a', 'c']);
      expect(
        response.search.hits.hits.map((h: any) => h.also_at_count),
      ).toEqual([1, 0]);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('RRF copies failed or incomplete'),
      );
    });

    it('falls back to seen copies when a kept service has no copy', async () => {
      copiesMode = 'miss-key';
      await run({ coords: COORDS });

      expect(mainIds()).toEqual(['a', 'c']);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('RRF copies failed or incomplete'),
      );
    });

    it('falls back to seen copies when the copies request is cut short', async () => {
      copiesMode = 'truncated';
      await run({ coords: COORDS });

      expect(mainIds()).toEqual(['a', 'c']);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('RRF copies failed or incomplete'),
      );
    });

    it('ranks services by their nearest copy with nearYou', async () => {
      keyword = ['c', 'a', 'b'];
      vector = ['a', 'c'];
      await run({ coords: COORDS });

      expect(mainIds()).toEqual(['b', 'c']);
      expect(pinnedIds()).toEqual(['b', 'c']);
      expect(requests.some(isProximity)).toBe(false);
    });

    it('keeps relevance order without coords for the same lists', async () => {
      keyword = ['c', 'a'];
      vector = ['a', 'c'];
      await run();

      expect(pinnedIds()).toEqual(['c', 'a']);
    });

    it('uses the proximity request when copies fell back', async () => {
      copiesMode = 'reject';
      keyword = ['a', 'c'];
      vector = ['c', 'a'];
      await run({ coords: COORDS });

      expect(requests.some(isProximity)).toBe(true);
      expect(pinnedIds()).toEqual(['c', 'a']);
    });

    it('filters the need count request to the shown docs', async () => {
      await run({ coords: COORDS }, { countCodes: ['N-FOD-01'] });

      const count = requests.find(isCount);
      const countIds = count.query.bool.filter.find((f: any) => f.ids).ids
        .values;
      expect(countIds).toEqual(['b', 'c']);
      expect(countIds).toEqual(mainIds());
    });

    it('drops a list copy of a crisis pinned service', async () => {
      crisis = ['c1'];
      universe = ['c1', 'c2', 'x'];
      keyword = ['c2', 'x'];
      vector = ['c2'];
      const response = await run(
        { coords: COORDS },
        { crisisPins: { count: 1, preferSelfHarm: false } },
      );

      expect(pinnedIds()).toEqual(['c1', 'x']);
      expect(response.crisisPinned).toEqual(['c1']);
      expect(pinnedIds()).not.toContain('c2');
    });
  });

  describe('map pins', () => {
    it('hold every copy of each kept service when the gate is on', async () => {
      const request = await service.buildPinsRequest(
        options({ coords: COORDS }),
      );

      const filter = (request.query as any).bool.filter;
      const ids = filter.find((f: any) => f.ids).ids.values as string[];
      expect([...ids].sort()).toEqual(['a', 'b', 'c']);
    });

    it('are the doc-level fused ids when the gate is off', async () => {
      dedupeFlag = undefined;
      await build();
      const request = await service.buildPinsRequest(
        options({ coords: COORDS }),
      );

      expect(requests.some(isCopies)).toBe(false);
      const pinned = (request.query as any).pinned;
      expect(pinned.ids).toEqual(['a', 'b', 'c']);
    });
  });
});
