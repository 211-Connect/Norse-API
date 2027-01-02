import { withDocValueReads } from './testing/doc-value-reads';
import { CRISIS_POOL } from 'src/v2/search/crisis-pool';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { HybridSearchService } from './hybrid-search.service';
import {
  FOLLOWERS_PER_GROUP_ADDRESS,
  PINS_PER_GROUP,
  SERVICE_KEY_SOURCE,
  publicGroupKey,
} from './internal/ranking/service-dedupe';
import { RankTrace } from './internal/ranking/rank-trace';
import * as degradedScope from 'src/common/degraded/degraded-scope';
import { TenantConfigService } from '../cms-config/tenant-config.service';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { createMetricsServiceMock } from 'src/metrics/testing/metrics-service.mock';
import { MetricsService } from 'src/metrics/metrics.service';

const mockServiceLift = jest.fn((): string[] => []);
jest.mock('./internal/name-match/name-match', () => ({
  ...jest.requireActual('./internal/name-match/name-match'),
  serviceLift: (...args: unknown[]) =>
    (mockServiceLift as (...a: unknown[]) => string[])(...args),
}));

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

type Doc = {
  service?: string;
  meters?: number;
  content?: string;
  lang?: string;
  point?: { lat: number; lon: number } | null;
  needs?: string[];
};

const BASE_DOCS: Record<string, Doc> = {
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
let DOCS: Record<string, Doc> = BASE_DOCS;
let configuredFacets: Array<{ facet: string; name: string }> = [];
const DEFAULT_UNIVERSE = ['a', 'b', 'c', 'x', 'solo'];

const COORDS = [-87.6, 41.9];

describe('HybridSearchService - service dedupe (service fold)', () => {
  let keywordScores: Record<string, number> = {};
  let service: HybridSearchService;
  let requests: any[];
  let followersMode: 'ok' | 'reject' | 'missing';
  let mainGate: Promise<void> | undefined;
  let keyword: string[];
  let vector: string[];
  let crisis: string[];
  let universe: string[];
  let copiesMode: 'ok' | 'reject' | 'miss-key' | 'truncated';
  let pinsMode: 'ok' | 'reject';
  let warn: jest.SpyInstance;
  let needBoost = 'false';
  let needHits: { id: string; score: number }[] = [];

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
  const pointOf = (id: string) =>
    DOCS[id]?.point ? { location: { point: DOCS[id].point } } : {};
  const isLeanCopies = (r: any) =>
    r.size === 10000 && r.stored_fields === '_none_';
  const isKeyRead = (r: any) =>
    Array.isArray(r._source) &&
    r._source.includes('service_id') &&
    r.query?.bool?.filter?.length === 1 &&
    r.query.bool.filter[0].ids !== undefined &&
    r.track_total_hits === false;
  const isCopies = (r: any) =>
    isLeanCopies(r) || (r.size === 1000 && r.stored_fields !== '_none_');
  const isKindMiles = (r: any) =>
    [100, 1000].includes(r.size) &&
    r.track_total_hits === false &&
    r.sort?.[0]?._geo_distance !== undefined &&
    !!r._source;
  const isProximity = (r: any) =>
    r._source === false &&
    Array.isArray(r.sort) &&
    r.query?.bool?.filter?.some?.((f: any) => f.ids);
  const isFollowers = (r: any) =>
    r.from === 0 &&
    !('sort' in r) &&
    !('aggs' in r) &&
    r.track_total_hits === false &&
    r.query?.bool?.filter?.length === 1 &&
    r.query.bool.filter[0].ids !== undefined;
  const isNarrow = (r: any) =>
    r._source === false &&
    !('sort' in r) &&
    JSON.stringify(r.query).includes('facets.languages.keyword');
  const isPinsRequest = (r: any) =>
    r.size === 10000 &&
    Array.isArray(r._source) &&
    r._source.includes('location.point');
  const isCount = (r: any) => r.size === 0 && r.aggs?.need_counts;
  const isCrisis = (r: any) =>
    r.size === 100 && JSON.stringify(r.query).includes('"RP-1500"');
  const isList = (r: any) =>
    (r.size === 100 || (r.size === 1000 && r.stored_fields === '_none_')) &&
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
      : r.query.bool?.should?.[0]?.rank_feature
        ? 'need'
        : 'keyword';
  const mainRequest = () =>
    requests.find(
      (r) =>
        r.size === 25 ||
        (r.track_total_hits === true && (r.query?.pinned || r.from === 0)),
    );
  const mainIds = () => {
    const r = mainRequest();
    const filter = r.query.pinned
      ? r.query.pinned.organic.bool.filter
      : r.query.bool.filter;
    return filter.find((f: any) => f.ids).ids.values as string[];
  };
  const pinnedIds = () => mainRequest().query.pinned.ids as string[];

  const distanceOf = (id: string) => DOCS[id]?.meters ?? 1e13;

  let kindMiles: number[] | 'reject' | undefined;
  let kindLocations: { meters: number; service: string }[] | undefined;
  afterEach(() => {
    kindMiles = undefined;
    kindLocations = undefined;
  });

  const build = async () => {
    requests = [];
    const esSearch = jest.fn((req: any) => {
      if (req.index === 'hybrid_taxonomies') {
        return Promise.resolve(taxonomyResponse);
      }
      requests.push(req);
      if (isKindMiles(req) && kindLocations) {
        return Promise.resolve({
          hits: {
            hits: kindLocations.slice(0, req.size).map((location, i) => ({
              _id: `kind${i}`,
              _source: {
                service: { name: location.service, summary: 'Food boxes' },
                organization: { name: 'Pantry Net' },
                location: { point: { lat: 47.25, lon: -122.45 } },
              },
              sort: [location.meters],
            })),
          },
        });
      }
      if (isKindMiles(req) && kindMiles) {
        return kindMiles === 'reject'
          ? Promise.reject(new Error('kind down'))
          : Promise.resolve({
              hits: {
                hits: kindMiles.map((lat, i) => ({
                  _id: `kind${i}`,
                  _source: { location: { point: { lat, lon: -122.45 } } },
                  sort: [0],
                })),
              },
            });
      }
      const withKey = Array.isArray(req._source)
        ? req._source.includes('service_id')
        : Array.isArray(req._source?.includes) &&
          req._source.includes.includes('service_id');

      if (isKeyRead(req) && req.from === undefined) {
        return Promise.resolve({
          hits: {
            hits: req.query.bool.filter[0].ids.values.map((id: string) => ({
              _id: id,
              _source: sourceOf(id, true),
            })),
          },
        });
      }
      if (isCopies(req)) {
        if (copiesMode === 'reject') {
          return Promise.reject(new Error('copies down'));
        }
        const filter = req.query.bool.filter;
        const last = filter[filter.length - 1];
        const wanted: string[] = (last.bool?.should[0] ?? last).ids.values;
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
              _source: {
                ...sourceOf(id, true),
                ...(DOCS[id].point &&
                  req._source?.includes?.('location.point') && {
                    location: { point: DOCS[id].point },
                  }),
              },
              ...(geo && { sort: [distanceOf(id)] }),
            })),
          },
        });
      }
      if (isNarrow(req)) {
        const wanted: string[] = req.query.bool.filter.find((f: any) => f.ids)
          .ids.values;
        const picked = JSON.stringify(req.query.bool.filter).match(
          /"facets\.languages\.keyword":"([^"]+)"/,
        )?.[1];
        return Promise.resolve({
          hits: {
            hits: wanted
              .filter((id) => DOCS[id]?.lang === picked)
              .map((id) => ({ _id: id })),
          },
        });
      }
      if (isPinsRequest(req)) {
        if (pinsMode === 'reject') {
          return Promise.reject(new Error('pins down'));
        }
        const all: string[] = req.query.bool.must[0].bool.filter.find(
          (f: any) => f.ids,
        ).ids.values;
        return Promise.resolve({
          hits: {
            total: { value: all.length, relation: 'eq' },
            hits: all
              .filter((id) => DOCS[id]?.point !== null)
              .map((id) => ({
                _id: id,
                _source: {
                  ...sourceOf(id, true),
                  name: `Name of ${id}`,
                  service_at_location_id: `sal-${id}`,
                  sune_needs: DOCS[id]?.needs ?? [],
                  location: {
                    point: DOCS[id]?.point ?? { lat: 41.9, lon: -87.6 },
                  },
                },
              })),
          },
        });
      }
      if (isFollowers(req)) {
        if (followersMode === 'reject') {
          return Promise.reject(new Error('followers down'));
        }
        const wanted: string[] = req.query.bool.filter[0].ids.values;
        const returned = (
          followersMode === 'missing' ? wanted.slice(1) : wanted
        )
          .slice()
          .reverse();
        return Promise.resolve({
          took: 1,
          timed_out: false,
          _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
          hits: {
            hits: returned.map((id) => ({
              _index: 'hybrid_search_resources_en',
              _id: id,
              _score: 1,
              _source: {
                name: id,
                ...sourceOf(id, true),
                ...pointOf(id),
                facets: {},
              },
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
      if (isList(req) && JSON.stringify(req.query).includes('crisis_p')) {
        return Promise.resolve({ hits: { hits: [] } });
      }
      if (isList(req)) {
        const kind = kindOf(req);
        if (kind === 'need') {
          return Promise.resolve({
            hits: {
              hits: needHits.map((h) => ({
                _id: h.id,
                _score: h.score,
                _source: {
                  ...sourceOf(h.id, true),
                  sune_need_weights: { 'N-FOD-01': 0.95 },
                },
              })),
            },
          });
        }
        const ids =
          kind === 'keyword' ? keyword : kind === 'vector' ? vector : [];
        return Promise.resolve({
          hits: {
            hits: ids.map((id, i) => ({
              _id: id,
              ...(i === 0 && { _score: 5 }),
              ...(kind === 'keyword' &&
                keywordScores[id] !== undefined && {
                  _score: keywordScores[id],
                }),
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
      if (
        req.size === 25 ||
        (req.track_total_hits === true && (req.query?.pinned || req.from === 0))
      ) {
        const all: string[] = req.query.pinned
          ? req.query.pinned.ids
          : (req.query.bool?.filter?.find((f: any) => f.ids)?.ids.values ??
            universe);
        const ids = all.slice(req.from ?? 0, (req.from ?? 0) + req.size);
        return (mainGate ?? Promise.resolve()).then(() => ({
          took: 1,
          timed_out: false,
          _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
          hits: {
            total: { value: all.length, relation: 'eq' },
            hits: ids.map((id) => ({
              _index: 'hybrid_search_resources_en',
              _id: id,
              _score: 1,
              sort: [1.7e38],
              _source: {
                name: id,
                ...sourceOf(id, true),
                ...pointOf(id),
                facets: {},
              },
            })),
          },
          aggregations: {},
        }));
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
              if (key === 'NEED_BOOST_ENABLED') return needBoost;
              return undefined;
            }),
          },
        },
        {
          provide: TenantConfigService,
          useValue: {
            getFacets: jest.fn(() => Promise.resolve(configuredFacets)),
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

  const leaders = (response: any): any[] =>
    response.search.hits.hits.filter((h: any) => !h.folded);
  const ids = (response: any): string[] =>
    response.search.hits.hits.map((h: any) => h._id);

  const addGroup = (
    prefix: string,
    count: number,
    metersFrom: number,
    step = 10,
  ): string[] => {
    const added: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = `${prefix}${i}`;
      DOCS[id] = { service: prefix, meters: metersFrom + i * step };
      added.push(id);
    }
    universe = [...universe, ...added];
    return added;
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
    DOCS = { ...BASE_DOCS };
    keywordScores = {};
    mockServiceLift.mockReset();
    mockServiceLift.mockReturnValue([]);
    followersMode = 'ok';
    needBoost = 'false';
    needHits = [];
    mainGate = undefined;
    configuredFacets = [];
    keyword = ['a', 'b', 'c'];
    vector = ['a', 'b'];
    crisis = [];
    universe = DEFAULT_UNIVERSE;
    copiesMode = 'ok';
    pinsMode = 'ok';
    await build();
  });

  describe('nearby over grouped results', () => {
    const MILE = 1609.344;
    const far = (miles: number) => {
      universe = ['x', 'y'];
      keyword = ['x', 'y'];
      vector = ['x'];
      DOCS.x = { service: 'X', meters: miles * MILE };
      DOCS.y = { service: 'Y', meters: 60 * MILE };
    };

    it('says none when every service is far', async () => {
      far(40);
      expect((await run({ coords: COORDS })).nearby).toBe('none');
    });

    it('says some when one service is near', async () => {
      far(3);
      expect((await run({ coords: COORDS })).nearby).toBe('some');
    });

    it('sends nothing when the copies read fails', async () => {
      far(40);
      copiesMode = 'reject';
      expect((await run({ coords: COORDS })).nearby).toBeUndefined();
    });
  });

  describe('the distance to the services of the kind, near you', () => {
    const MILE = 1609.344;
    const between = Array.from({ length: 16 }, (_, i) => `x${i}`);
    const setup = () => {
      universe = ['far', ...between, 'in'];
      keyword = universe;
      vector = universe;
      DOCS.far = { service: 'F', meters: 30 * MILE };
      DOCS.in = { service: 'I', meters: 0.2 * MILE };
      for (const id of between) DOCS[id] = { service: id };
    };
    const farFirst = async () => {
      const order = leaders(await run({ coords: COORDS })).map(
        (h: any) => h._id,
      );
      return order.indexOf('far') < order.indexOf('in');
    };
    const services = (count: number, miles: number, name: string) =>
      Array.from({ length: count }, (_, i) => ({
        meters: miles * MILE,
        service: `${name} ${i}`,
      }));

    it('reads the miles of the kind from the point', async () => {
      setup();
      kindLocations = services(20, 40, 'Rare');
      expect(await farFirst()).toBe(true);
      kindLocations = services(20, 0.3, 'Near');
      expect(await farFirst()).toBe(false);
    });

    it('reads more locations when one service with many sites fills the first read', async () => {
      setup();
      kindLocations = [
        ...Array.from({ length: 100 }, () => ({
          meters: 0.3 * MILE,
          service: 'Mobile pantry',
        })),
        ...services(19, 40, 'Rare'),
      ];
      expect(await farFirst()).toBe(true);
      expect(requests.filter(isKindMiles).map((r) => r.size)).toEqual([
        100, 1000,
      ]);
    });

    it('reads once when the first read holds every location', async () => {
      setup();
      kindLocations = services(3, 1, 'Near');
      await run({ coords: COORDS });
      expect(requests.filter(isKindMiles).map((r) => r.size)).toEqual([100]);
    });
  });

  describe('area outlines', () => {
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
    const area = (distance = 0) => ({
      regionIds: ['city:tacoma'],
      distance,
      radiusMatch: 'located',
      unlocated: 'virtual',
      outlines: [outline],
    });
    const inTown = { lat: 47.25, lon: -122.45 };
    const farAway = { lat: 47.6, lon: -122.45 };
    const setup = () => {
      universe = ['far', 'in'];
      keyword = ['far', 'in'];
      vector = ['far', 'in'];
      DOCS.far = { service: 'F', point: farAway };
      DOCS.in = { service: 'I', point: inTown };
    };

    it('ranks an in-town service above a far one of equal relevance', async () => {
      setup();
      const plain = await run({}, {});
      const withOutline = await run({}, { area: area() });
      expect(leaders(plain).map((h: any) => h._id)).toEqual(['far', 'in']);
      expect(leaders(withOutline).map((h: any) => h._id)).toEqual([
        'in',
        'far',
      ]);
    });

    it('shows the copy nearest the outline', async () => {
      universe = ['a', 'b'];
      keyword = ['a', 'b'];
      vector = ['a', 'b'];
      DOCS.a = { service: 'S', point: farAway };
      DOCS.b = { service: 'S', point: inTown };
      expect(ids(await run({}, {}))[0]).toBe('a');
      expect(ids(await run({}, { area: area() }))[0]).toBe('b');
    });

    it('makes one extra Elasticsearch call: the nearest services of the kind, from the middle of the outline', async () => {
      setup();
      await run({}, {});
      const before = requests.length;
      expect(requests.filter(isKindMiles)).toHaveLength(0);
      requests = [];
      await run({}, { area: area() });
      expect(requests.length).toBe(before + 1);
      expect(requests.filter(isCopies)[0]._source).toContain('location.point');
      const [kind] = requests.filter(isKindMiles);
      expect(kind.query.bool.filter).toContainEqual({
        exists: { field: 'location.point' },
      });
      expect(kind.query.bool.minimum_should_match).toBe(1);
      expect(kind.query.bool.filter).toContainEqual({
        term: { tenant_id: expect.any(String) },
      });
    });

    it('a far service keeps its place where the kind is rare, and loses it where the kind is near', async () => {
      setup();
      const between = Array.from({ length: 16 }, (_, i) => `x${i}`);
      universe = ['far', ...between, 'in'];
      keyword = universe;
      vector = universe;
      for (const id of between) DOCS[id] = { service: id };
      const farFirst = async () => {
        const order = leaders(await run({}, { area: area() })).map(
          (h: any) => h._id,
        );
        return order.indexOf('far') < order.indexOf('in');
      };
      kindMiles = [48.6];
      expect(await farFirst()).toBe(true);
      kindMiles = [inTown.lat];
      expect(await farFirst()).toBe(false);
    });

    it.each([
      ['fails', 'reject' as const, 1],
      ['finds nothing', [], 0],
    ])(
      'orders by the distances of the list when the kind read %s',
      async (_, read, degraded) => {
        const noted = jest.spyOn(degradedScope, 'noteDegraded');
        const degradedCalls = async () => {
          const before = noted.mock.calls.length;
          const response = await run({}, { area: area() });
          return { response, calls: noted.mock.calls.length - before };
        };
        setup();
        kindMiles = [inTown.lat];
        const healthy = await degradedCalls();
        kindMiles = read;
        const { response, calls } = await degradedCalls();
        noted.mockRestore();
        expect(leaders(response).map((h: any) => h._id)).toEqual(['in', 'far']);
        expect(calls - healthy.calls).toBe(degraded);
      },
    );

    it('asks for no kind distance when the list is sorted by distance from the outline', async () => {
      setup();
      await run({ sort: 'distance' }, { area: area() });
      expect(requests.filter(isKindMiles)).toHaveLength(0);
    });

    it('gives each hit its miles from the outline: 0 inside, miles outside', async () => {
      setup();
      const response = await run({}, { area: area() });
      const miles = Object.fromEntries(
        leaders(response).map((h: any) => [h._id, h.distance_miles]),
      );
      expect(miles.in).toBe(0);
      expect(miles.far).toBeGreaterThan(20);
      expect(miles.far).toBeLessThan(24);
    });

    it('sends no miles field without an area outline or without a map point', async () => {
      setup();
      DOCS.in = { service: 'I' };
      const plain = await run({}, {});
      expect(leaders(plain).some((h: any) => 'distance_miles' in h)).toBe(
        false,
      );
      const withOutline = await run({}, { area: area() });
      const byId = Object.fromEntries(
        leaders(withOutline).map((h: any) => [h._id, h]),
      );
      expect('distance_miles' in byId.in).toBe(false);
      expect(typeof byId.far.distance_miles).toBe('number');
    });

    it('keeps relevance order when the copies read fails', async () => {
      setup();
      copiesMode = 'reject';
      const response = await run({}, { area: area() });
      expect(ids(response)).toEqual(['far', 'in']);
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
      const hits = leaders(response);
      expect(hits.map((h: any) => h.also_at_count)).toEqual([1, 0]);
      expect(response.search.hits.total.value).toBe(3);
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
      expect(leaders(response).map((h: any) => h.also_at_count)).toEqual([
        1, 0,
      ]);
    });

    it('folds docs with different service ids that share name, org and summary', async () => {
      universe = ['w1', 'w2', 'w3'];
      keyword = ['w1', 'w3', 'w2'];
      vector = ['w1'];
      const response = await run({ coords: COORDS });

      expect(mainIds()).toEqual(['w2', 'w3']);
      expect(leaders(response).map((h: any) => h.also_at_count)).toEqual([
        1, 0,
      ]);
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
      expect(leaders(response).map((h: any) => h.also_at_count)).toEqual([
        1, 0,
      ]);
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

    it('equal need scores take equal ranks: the nearer service leads the near-you order', async () => {
      needBoost = 'true';
      await build();
      needHits = [
        { id: 'x', score: 3 },
        { id: 'c', score: 3 },
      ];
      keyword = ['a'];
      vector = ['a'];
      await run(
        { coords: COORDS },
        {
          needScores: [
            { code: 'N-FOD-01', tier: 'tier2', score: 1, picked: true },
          ],
          fusionPlanFor: () => ({
            textWeight: 1,
            needWeight: 1,
            tieAwareNeeds: true,
            cut: 'always',
          }),
        },
      );
      const order = mainIds();
      expect(order.indexOf('c')).toBeLessThan(order.indexOf('x'));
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
        { crisisPins: { count: 1, pool: CRISIS_POOL } },
      );

      expect(pinnedIds()).toEqual(['c1', 'x']);
      expect(response.crisisPinned).toEqual(['c1']);
      expect(pinnedIds()).not.toContain('c2');
    });
  });

  describe('map pins', () => {
    it('hold every copy of each kept service when the gate is on', async () => {
      const { request } = await service.buildPinsRequest(
        options({ coords: COORDS }),
      );

      const filter = (request.query as any).bool.filter;
      const ids = filter.find((f: any) => f.ids).ids.values as string[];
      expect([...ids].sort()).toEqual(['a', 'b', 'c']);
    });
  });

  describe('fold', () => {
    const FIELDS = ['group_key', 'folded', 'group_size', 'group_total'];
    const followerRequests = () => requests.filter(isFollowers);
    const keyOf = (key: string) => publicGroupKey('tenant-a', key);

    it('puts followers after their leader, then the next leader', async () => {
      const response = await run({ coords: COORDS });

      expect(ids(response)).toEqual(['b', 'a', 'c']);
      const [b, a, c] = response.search.hits.hits;
      expect(b.group_key).toBe(keyOf('S'));
      expect(a.group_key).toBe(keyOf('S'));
      expect(c.group_key).toBe(keyOf('T'));
      expect(b.folded).toBeUndefined();
      expect(a.folded).toBe(true);
      expect(c.folded).toBeUndefined();
      expect(b.group_size).toBe(2);
      expect(b.also_at_count).toBe(1);
      expect(b.group_total).toBeUndefined();
      expect(c.group_size).toBe(1);
      expect(c.also_at_count).toBe(0);
      expect(a.group_size).toBeUndefined();
      expect(response.search.hits.total.value).toBe(3);
      expect(followerRequests()).toHaveLength(1);
    });

    it('sends the follower request while the main search is still running', async () => {
      let release: () => void = () => undefined;
      mainGate = new Promise<void>((resolve) => (release = resolve));
      const pending = run({ coords: COORDS });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(followerRequests()).toHaveLength(1);
      release();
      const response = await pending;
      expect(ids(response)).toEqual(['b', 'a', 'c']);
      expect(followerRequests()).toHaveLength(1);
    });

    it('sends the follower request without sort, aggs or total count', async () => {
      await run({ coords: COORDS });

      const [req] = followerRequests();
      expect(req.size).toBe(1);
      expect(req.query).toEqual({
        bool: { filter: [{ ids: { values: ['a'] } }] },
      });
      expect('sort' in req).toBe(false);
      expect('aggs' in req).toBe(false);
      expect(req.track_total_hits).toBe(false);
    });

    it('caps followers per group and reports the group total', async () => {
      universe = [];
      const g = addGroup('G', 16, 100);
      keyword = g;
      vector = [];
      const response = await run({ coords: COORDS });

      expect(ids(response)).toEqual(
        g.slice(0, 1 + FOLLOWERS_PER_GROUP_ADDRESS),
      );
      const [leader] = response.search.hits.hits;
      expect(leader.group_size).toBe(4);
      expect(leader.group_total).toBe(16);
      expect(leader.also_at_count).toBe(3);
    });

    it('fills the page with a quarter leaders, then followers dealt evenly', async () => {
      universe = [];
      const groups = Array.from({ length: 12 }, (_, i) =>
        addGroup(`P${i}_`, 11, 100 + i * 1000),
      );
      keyword = groups.flat();
      vector = [];
      const response = await run({ coords: COORDS });

      const hits = response.search.hits.hits;
      expect(hits).toHaveLength(25);
      const lead = leaders(response);
      expect(lead).toHaveLength(7);
      expect(lead.map((h: any) => h.group_size)).toEqual([4, 4, 4, 4, 3, 3, 3]);
      expect(lead[0].group_total).toBe(11);
      expect(followerRequests()[0].size).toBe(18);
      expect(response.search.hits.total.value).toBe(45);
    });

    describe('followersPerService', () => {
      const twelveGroups = () => {
        universe = [];
        const groups = Array.from({ length: 12 }, (_, i) =>
          addGroup(`P${i}_`, 11, 100 + i * 1000),
        );
        keyword = groups.flat();
        vector = [];
        return groups;
      };

      it('with 0 returns only leaders, no follower request, and counts services in limit', async () => {
        twelveGroups();
        const response = await run(
          { coords: COORDS, limit: 10 },
          { followersPerService: 0 },
        );

        const hits = response.search.hits.hits;
        expect(hits).toHaveLength(10);
        expect(leaders(response)).toHaveLength(10);
        expect(hits.some((h: any) => h.folded)).toBe(false);
        expect(followerRequests()).toHaveLength(0);
        for (const hit of hits) {
          expect(hit.group_size).toBe(1);
          expect(hit.also_at_count).toBe(0);
          expect(hit.group_total).toBe(11);
        }
        expect(response.search.hits.total.value).toBe(12);
      });

      it('with 0 puts the last 2 services on page 2', async () => {
        twelveGroups();
        const response = await run(
          { coords: COORDS, limit: 10, page: 2 },
          { followersPerService: 0 },
        );

        expect(leaders(response)).toHaveLength(2);
        expect(response.search.hits.hits).toHaveLength(2);
        expect(response.search.hits.total.value).toBe(12);
      });

      it('with absent counts every leader and follower, so the last page is reachable and none is empty', async () => {
        twelveGroups();
        const first = await run({ coords: COORDS, limit: 10 });
        const total = first.search.hits.total.value;
        const pages = Math.ceil(total / 10);
        expect(total).toBe(40);
        expect(pages).toBe(4);
        let shown = 0;
        for (let page = 1; page <= pages; page++) {
          const response = await run({ coords: COORDS, limit: 10, page });
          const size = response.search.hits.hits.length;
          expect(size).toBeGreaterThan(0);
          if (page < pages) expect(size).toBe(10);
          shown += size;
        }
        expect(shown).toBe(total);
      });

      it('with 1 counts leaders plus one follower each', async () => {
        twelveGroups();
        const response = await run(
          { coords: COORDS, limit: 10 },
          { followersPerService: 1 },
        );
        expect(response.search.hits.total.value).toBe(24);
      });

      it('with 1 gives no leader more than one follower', async () => {
        twelveGroups();
        const response = await run(
          { coords: COORDS },
          { followersPerService: 1 },
        );

        const lead = leaders(response);
        expect(lead.length).toBeGreaterThan(0);
        for (const hit of lead) {
          expect(hit.group_size).toBeLessThanOrEqual(2);
        }
        expect(lead).toHaveLength(12);
        expect(response.search.hits.hits).toHaveLength(24);
      });

      it('with 7 on a coordinates search gives the same page as the cap of 3', async () => {
        twelveGroups();
        const absent = await run({ coords: COORDS });
        const seven = await run({ coords: COORDS }, { followersPerService: 7 });

        expect(ids(seven)).toEqual(ids(absent));
        expect(leaders(seven).map((h: any) => h.group_size)).toEqual(
          leaders(absent).map((h: any) => h.group_size),
        );
      });
    });

    it('starts page 2 at the next unshown service and ends short when results run out', async () => {
      universe = [];
      const groups = Array.from({ length: 12 }, (_, i) =>
        addGroup(`P${i}_`, 11, 100 + i * 1000),
      );
      keyword = groups.flat();
      vector = [];
      const response = await run({ coords: COORDS, page: 2 });

      const lead = leaders(response);
      expect(lead[0].group_key).toBe(keyOf('P7_'));
      expect(lead).toHaveLength(5);
      expect(response.search.hits.hits).toHaveLength(20);
    });

    describe('reach cap', () => {
      const setup = () => {
        universe = [];
        const near = addGroup('R', 13, 100);
        DOCS.Rfar = { service: 'R', meters: 100000 };
        universe.push('Rfar');
        keyword = [...near, 'Rfar'];
        vector = [];
        return near;
      };

      it('drops a copy past 50 miles with coords and no distance', async () => {
        setup();
        const response = await run({ coords: COORDS });

        expect(ids(response)).not.toContain('Rfar');
        expect(response.search.hits.hits[0].group_total).toBe(13);
      });

      it('leaves the copy to the filters when a distance is sent', async () => {
        setup();
        const response = await run({ coords: COORDS, distance: 25 });

        expect(response.search.hits.hits[0].group_total).toBe(14);
      });

      it('does not apply without coords', async () => {
        setup();
        const response = await run();

        expect(response.search.hits.hits[0].group_total).toBe(14);
      });
    });

    it('orders followers by fused rank without coords', async () => {
      universe = ['a', 'b', 'c1', 'c2'];
      keyword = ['c2', 'a', 'b', 'c1'];
      vector = ['b'];
      const response = await run();

      expect(ids(response)).toEqual(['b', 'c2', 'a', 'c1']);
    });

    it('returns leaders only when the follower read fails', async () => {
      followersMode = 'reject';
      const noted = jest.spyOn(degradedScope, 'noteDegraded');
      const response = await run({ coords: COORDS });

      expect(ids(response)).toEqual(['b', 'c']);
      for (const h of response.search.hits.hits) {
        expect(h.group_key).toBeDefined();
        expect(h.group_size).toBeUndefined();
        expect(h.group_total).toBeUndefined();
        expect(h.also_at_count).toBeUndefined();
        expect(h.folded).toBeUndefined();
      }
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('RRF followers failed, leaders only'),
      );
      expect(noted).toHaveBeenCalled();
      noted.mockRestore();
    });

    it('skips a follower the read did not return and marks the answer degraded', async () => {
      const noted = jest.spyOn(degradedScope, 'noteDegraded');
      followersMode = 'missing';
      const response = await run({ coords: COORDS });

      expect(ids(response)).toEqual(['b', 'c']);
      expect(response.search.hits.hits[0].group_size).toBe(1);
      expect(noted).toHaveBeenCalled();
      noted.mockRestore();
    });

    it('makes no follower call when the copy read failed', async () => {
      copiesMode = 'reject';
      const response = await run({ coords: COORDS });

      expect(followerRequests()).toHaveLength(0);
      for (const h of response.search.hits.hits) {
        expect(h.group_key).toBeDefined();
        expect(h.group_size).toBeUndefined();
        expect(h.group_total).toBeUndefined();
        expect(h.folded).toBeUndefined();
      }
      expect(leaders(response).map((h: any) => h.also_at_count)).toEqual([
        1, 0,
      ]);
    });

    it('adds nothing with group_by location', async () => {
      const response = await run({ coords: COORDS }, { groupBy: 'location' });

      expect(followerRequests()).toHaveLength(0);
      for (const h of response.search.hits.hits) {
        for (const field of [...FIELDS, 'also_at_count']) {
          expect(h).not.toHaveProperty(field);
        }
      }
    });

    it('never repeats a follower that is also a leader', async () => {
      DOCS.c3 = { service: 'S', meters: 500 };
      universe = ['c1', 'c2', 'c3', 'x'];
      crisis = ['c1', 'c2'];
      keyword = ['c2', 'c3', 'x'];
      vector = ['c2'];
      const response = await run(
        { coords: COORDS },
        { crisisPins: { count: 2, pool: CRISIS_POOL } },
      );

      const all = ids(response);
      expect(new Set(all).size).toBe(all.length);
      expect(all).toEqual(expect.arrayContaining(['c1', 'c2']));
    });

    it('keeps a crisis pinned leader first and the nearest location below it', async () => {
      crisis = ['c1'];
      universe = ['c1', 'c2', 'x'];
      keyword = ['c2', 'x'];
      vector = ['c2'];
      const response = await run(
        { coords: COORDS },
        { crisisPins: { count: 1, pool: CRISIS_POOL } },
      );

      expect(ids(response)[0]).toBe('c1');
      expect(response.search.hits.hits[0].folded).toBeUndefined();
      expect(ids(response)).toEqual(['c1', 'c2', 'x']);
      expect(response.search.hits.hits[1].folded).toBe(true);
    });

    it('gives twin tenants different group keys', async () => {
      const a = await run({ coords: COORDS });
      const b = await run(
        { coords: COORDS },
        { headers: { ...headers, 'x-tenant-id': 'tenant-b' } },
      );

      expect(a.search.hits.hits[0].group_key).toBe(keyOf('S'));
      expect(b.search.hits.hits[0].group_key).toBe(
        publicGroupKey('tenant-b', 'S'),
      );
      expect(b.search.hits.hits[0].group_key).not.toBe(
        a.search.hits.hits[0].group_key,
      );
    });

    describe('pins', () => {
      it('hold up to 11 copies of a group with one group key, leader first', async () => {
        universe = [];
        const g = addGroup('G', 20, 100);
        DOCS.Gfar = { service: 'G', meters: 100000 };
        universe.push('Gfar');
        keyword = [...g, 'Gfar'];
        vector = [];
        const { request, groupKeyOfDoc } = await service.buildPinsRequest(
          options({ coords: COORDS }),
        );

        const filter = (request.query as any).bool.filter;
        const pinIds = filter.find((f: any) => f.ids).ids.values as string[];
        expect(pinIds).toHaveLength(PINS_PER_GROUP);
        expect(pinIds[0]).toBe('G0');
        expect(pinIds).not.toContain('Gfar');
        for (const id of pinIds) {
          expect(groupKeyOfDoc!.get(id)).toBe(keyOf('G'));
        }
        expect(groupKeyOfDoc!.has('Gfar')).toBe(false);
      });
    });
  });

  describe('facet filters on followers', () => {
    const facetRequestOf = () =>
      requests.find(
        (r) => r.aggs && r.query?.bool?.filter?.some?.((f: any) => f.ids),
      );
    const filtered = (extra: Record<string, unknown> = {}) =>
      run({
        relevance_cutoff: 'on',
        filters: { languages: 'Spanish' },
        ...extra,
      });

    beforeEach(() => {
      configuredFacets = [{ facet: 'languages', name: 'Languages' }];
      DOCS = {
        ...BASE_DOCS,
        a: { service: 'S', meters: 9000, lang: 'Spanish' },
        b: { service: 'S', meters: 100 },
        c: { service: 'T', meters: 5000, lang: 'Spanish' },
      };
    });

    it('drops a follower that fails the facet filter from the page and the total', async () => {
      const response = await filtered();

      expect(ids(response)).toEqual(['a', 'c']);
      expect(response.search.hits.total.value).toBe(2);
    });

    it('promotes the best matching follower when the leader fails the filter', async () => {
      DOCS.a = { service: 'S', meters: 9000 };
      DOCS.b = { service: 'S', meters: 100, lang: 'Spanish' };
      const response = await filtered();

      expect(ids(response)).toEqual(['b', 'c']);
      expect(response.search.hits.total.value).toBe(2);
    });

    it('drops the group when no member matches the filter', async () => {
      DOCS.a = { service: 'S', meters: 9000 };
      const response = await filtered();

      expect(ids(response)).toEqual(['c']);
      expect(response.search.hits.total.value).toBe(1);
    });

    it('counts the followers of the kept services in the facet scope', async () => {
      await filtered();

      const scope = facetRequestOf().query.bool.filter.find((f: any) => f.ids);
      expect([...scope.ids.values].sort()).toEqual(['a', 'b', 'c']);
    });

    it('keeps a follower that passes the facet filter', async () => {
      DOCS.b.lang = 'Spanish';
      const response = await filtered();

      expect(ids(response)).toEqual(['a', 'b', 'c']);
      expect(response.search.hits.total.value).toBe(2);
    });

    it('a crisis pin keeps only the matching locations of its service below it', async () => {
      DOCS.a2 = { service: 'S', meters: 20000, lang: 'Spanish' };
      universe = ['a', 'a2', 'b', 'c'];
      crisis = ['a2'];
      const response = await run(
        { relevance_cutoff: 'on', filters: { languages: 'Spanish' } },
        { crisisPins: { count: 1, pool: CRISIS_POOL } },
      );

      expect(ids(response)).toEqual(['a2', 'a', 'c']);
    });

    it('counts followers in the facet scope without a facet filter', async () => {
      await run({ relevance_cutoff: 'on' });

      const scope = facetRequestOf().query.bool.filter.find((f: any) => f.ids);
      expect([...scope.ids.values].sort()).toEqual(['a', 'b', 'c']);
    });

    it('makes no follower narrowing request without a facet filter', async () => {
      await run({ relevance_cutoff: 'on' });

      expect(requests.filter(isNarrow)).toHaveLength(0);
    });
  });

  describe('pins in the response', () => {
    const keyOf = (key: string) => publicGroupKey('tenant-a', key);
    const pinIds = (response: any): string[] =>
      response.pins.map((p: any) => p.id);

    it('sends no pins and no extra read unless asked', async () => {
      const response = await run({ coords: COORDS });
      expect(response.pins).toBeUndefined();
      expect(requests.some(isPinsRequest)).toBe(false);
    });

    it('holds the same ids as the pins request of the same search', async () => {
      universe = [];
      const g = addGroup('G', 4, 100);
      const [solo] = addGroup('H', 1, 100);
      keyword = [...g, solo];
      vector = [];
      const { request } = await service.buildPinsRequest(
        options({ coords: COORDS }),
      );
      const expected = (request.query as any).bool.filter.find(
        (f: any) => f.ids,
      ).ids.values as string[];

      const response = await run({ coords: COORDS }, { withPins: true });

      expect(pinIds(response).sort()).toEqual([...expected].sort());
      expect(pinIds(response).length).toBeGreaterThan(
        response.search.hits.hits.filter((h: any) => !h.folded).length - 1,
      );
    });

    it('gives each pin a point and the group key of its hit', async () => {
      universe = [];
      const g = addGroup('G', 3, 100);
      keyword = g;
      vector = [];
      DOCS.G0.point = { lat: 47.6, lon: -122.3 };
      DOCS.G0.needs = ['N-FOD', 'N-FOD-01'];

      const response = await run({ coords: COORDS }, { withPins: true });

      const pin = response.pins.find((p: any) => p.id === 'G0');
      expect(pin).toEqual({
        id: 'G0',
        lat: 47.6,
        lng: -122.3,
        name: 'Name of G0',
        service_at_location_id: 'sal-G0',
        group_key: keyOf('G'),
        needs: ['N-FOD', 'N-FOD-01'],
      });
    });

    it('leaves out a location with no point', async () => {
      universe = [];
      const g = addGroup('G', 3, 100);
      keyword = g;
      vector = [];
      DOCS.G1.point = null;

      const response = await run({ coords: COORDS }, { withPins: true });

      expect(pinIds(response)).not.toContain('G1');
      expect(pinIds(response)).toContain('G0');
    });

    it('leaves pins out and marks the answer not storable when the pin read fails', async () => {
      pinsMode = 'reject';

      const response = await run({ coords: COORDS }, { withPins: true });

      expect(response.pins).toBeUndefined();
      expect(response.pinsFailed).toBe(true);
      expect(response.search.hits.hits.length).toBeGreaterThan(0);
    });

    it('sends no pins and makes no pin read when fusion does not run', async () => {
      const response = await run(
        { coords: COORDS },
        { withPins: true, rankingVersion: 'v1' },
      );

      expect(response.pins).toBeUndefined();
      expect(response.pinsFailed).toBeUndefined();
      expect(requests.some(isPinsRequest)).toBe(false);
    });

    it('reads the page from the same kept set as before', async () => {
      const plain = await run({ coords: COORDS });
      const withPins = await run({ coords: COORDS }, { withPins: true });
      expect(ids(withPins)).toEqual(ids(plain));
      expect(withPins.search.hits.total).toEqual(plain.search.hits.total);
    });
  });

  describe('rank trace', () => {
    const traced = async (extra: Record<string, unknown> = {}, query = {}) => {
      const rankTrace = new RankTrace();
      const response = await run(query, { ...extra, rankTrace });
      return {
        response,
        lists: rankTrace.lists(),
        hits: leaders(response).map((h: any) => rankTrace.hit(h._id)),
      };
    };
    const sumOf = (hit: any) =>
      Object.values(hit.lists as Record<string, { points: number }>).reduce(
        (sum, part) => sum + part.points,
        0,
      );

    it.each([['service'], [undefined]])(
      'gives the parts of each result, which add up to the order (group %s)',
      async (groupBy) => {
        const plain = await run({}, { groupBy });
        const { response, lists, hits } = await traced({ groupBy });

        expect(ids(response)).toEqual(ids(plain));
        expect(lists.map((l) => [l.name, l.state])).toEqual([
          ['keyword', 'ok'],
          ['vector', 'ok'],
          ['taxonomy', 'ok'],
        ]);
        for (const hit of hits as any[]) {
          expect(hit.placed_by).toBe('points');
          expect(sumOf(hit)).toBeCloseTo(hit.points, 10);
        }
        const points = (hits as any[]).map((h) => h.points);
        expect(points).toEqual([...points].sort((a, b) => b - a));
        expect((hits as any[])[0].lists.keyword).toMatchObject({
          rank: 1,
          weight: 1,
          item_weight: 1,
        });
      },
    );

    it('names the distance rule and its numbers near a location', async () => {
      const { hits } = await traced({}, { coords: COORDS });

      for (const hit of hits as any[]) {
        expect(hit.placed_by).toBe('distance');
        const { relevance, loss, score, miles } = hit.distance;
        expect(score).toBeCloseTo(relevance - loss, 10);
        expect(miles).toBeGreaterThan(0);
      }
    });

    it('says that a list failed and gives it no points', async () => {
      jest.spyOn(service, 'embedQuery').mockResolvedValue(undefined as any);
      const { lists, hits } = await traced();

      expect(lists).toContainEqual({ name: 'vector', state: 'failed' });
      expect((hits as any[])[0].lists.vector).toBeUndefined();
    });

    it('names the sort that replaces the points', async () => {
      const { hits } = await traced({}, { coords: COORDS, sort: 'distance' });

      for (const hit of hits as any[]) expect(hit.placed_by).toBe('sort');
    });

    it('names the pin that set a place', async () => {
      crisis = ['solo'];
      const { response, hits } = await traced({
        crisisPins: { count: 1, pool: CRISIS_POOL },
      });

      expect(ids(response)[0]).toBe('solo');
      expect((hits as any[])[0].placed_by).toBe('crisis_pin');
    });
  });
});
