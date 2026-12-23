import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { HybridSearchService } from './hybrid-search.service';
import { MAIN_PARTY } from './tab-batch';
import { FakeDoc, FakeHybridIndex } from './testing/fake-hybrid-index';
import { runTrackingDegraded } from 'src/common/degraded/degraded-scope';
import { TenantConfigService } from '../cms-config/tenant-config.service';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { createMetricsServiceMock } from 'src/metrics/testing/metrics-service.mock';
import { MetricsService } from 'src/metrics/metrics.service';

const NEED = 'N-FOD-01';
const TOP = 0.8;

const services = (
  prefix: string,
  count: number,
  doc: (i: number) => Partial<FakeDoc>,
  locations = 1,
): FakeDoc[] =>
  Array.from({ length: count }, (_, i) =>
    Array.from({ length: locations }, (_, copy) => ({
      id: `${prefix}${i}-${copy}`,
      service: `${prefix}${i}`,
      closeness: 0,
      meters: 1000 + 10 * i + copy,
      ...doc(i),
    })),
  ).flat();

const BEST = 130;
const MORE = 90;
const DOCS: FakeDoc[] = [
  ...services(
    'best',
    BEST,
    (i) => ({
      closeness: TOP - 0.0001 * i,
      word: i % 2 ? 3 : undefined,
      needs: { [NEED]: 0.95 },
      facets: { languages: [i % 3 ? 'Spanish' : 'Thai'] },
      meters: 5000 + (i % 7) * 900 + i,
    }),
    2,
  ),
  ...services('more', MORE, (i) => ({
    closeness: 0.91 * TOP - 0.0001 * i,
    facets: { languages: ['Spanish'] },
  })),
  ...services('noise', 60, () => ({ closeness: 0.3 * TOP, word: 0.1 })),
];

const isEvidenceRead = (request: any) =>
  request.query?.script_score?.min_score !== undefined;

describe('HybridSearchService - the lists Best and All', () => {
  let index: FakeHybridIndex;
  let service: HybridSearchService;

  const build = async (docs: FakeDoc[] = DOCS) => {
    index = new FakeHybridIndex(docs);
    const module = await Test.createTestingModule({
      providers: [
        HybridSearchService,
        {
          provide: ElasticsearchService,
          useValue: {
            search: index.search,
            indices: { existsAlias: () => Promise.resolve(false) },
          },
        },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) =>
              ({
                EMBEDDING_BASE_URL: 'https://embed.example',
                EMBEDDING_MODEL: 'model-x',
                RUNPOD_API_KEY: 'key',
                NEED_BOOST_ENABLED: 'true',
              })[key],
          },
        },
        {
          provide: TenantConfigService,
          useValue: {
            getFacets: () =>
              Promise.resolve([{ facet: 'languages', name: 'Languages' }]),
            getSearchConfig: () => Promise.resolve({}),
          },
        },
        {
          provide: RequestCacheService,
          useValue: {
            getOrSet: (_key: string, read: () => unknown) => read(),
            getMany: (keys: string[]) =>
              Promise.resolve(keys.map(() => undefined)),
            setMany: () => Promise.resolve(),
          },
        },
        { provide: MetricsService, useValue: createMetricsServiceMock() },
      ],
    }).compile();
    service = module.get(HybridSearchService);
    jest.spyOn(service, 'embedQuery').mockResolvedValue([1]);
    jest
      .spyOn((service as any).logger, 'warn')
      .mockImplementation(() => undefined);
  };
  beforeEach(() => build());

  const options = (
    query: Record<string, unknown> = {},
    extra: any = {},
  ): any => ({
    headers: { 'x-tenant-id': 'tenant-a', 'accept-language': 'en' },
    query: {
      query: 'food shelf',
      page: 1,
      limit: 25,
      filters: {},
      distance: 0,
      taxonomy: [],
      relevance_cutoff: 'on',
      ...query,
    },
    rankingVersion: 'v2',
    groupBy: 'service',
    needScores: [{ code: NEED, tier: 'tier2', score: 0.99 }],
    ...extra,
  });
  const leadersOf = (answer: any): string[] =>
    answer.search.hits.hits
      .filter((hit: any) => !hit.folded)
      .map((hit: any) => hit._source.service_id);
  const totalOf = (answer: any): number => answer.search.hits.total.value;

  const everyPage = async (query: any, extra: any) => {
    const seen: string[] = [];
    let total = 0;
    for (let page = 1; ; page++) {
      const answer = await service.searchHybrid(
        options({ ...query, page }, extra),
      );
      total = totalOf(answer);
      const rows = leadersOf(answer);
      if (rows.length === 0) break;
      seen.push(...rows);
    }
    return { seen, total };
  };
  const pinned = async (query: any, extra: any) => {
    const { request } = await service.buildPinsRequest(
      options({ ...query, limit: 10_000 }, extra),
    );
    const { hits } = await index.search(request);
    return hits.hits.map((hit: any) => hit._id) as string[];
  };
  const serviceOf = (id: string) => id.replace(/-\d+$/, '');

  describe.each([
    ['best', BEST],
    ['all', BEST + MORE],
  ] as const)('%s', (list, size) => {
    it.each([
      ['relevance', {}],
      ['relevance near a point', { coords: [-122, 47] }],
      ['distance', { sort: 'distance', coords: [-122, 47] }],
      ['name', { sort: 'name' }],
    ])(
      'sort %s: total = the rows of every page = the services on the pins',
      async (_name, query) => {
        const { seen, total } = await everyPage(query, { list });
        expect(total).toBe(size);
        expect(seen).toHaveLength(size);
        expect(new Set(seen).size).toBe(size);
        const pins = await pinned(query, { list });
        expect(new Set(pins.map(serviceOf))).toEqual(new Set(seen));
        expect(pins).toHaveLength(size + BEST);
      },
    );

    it('a filter count equals the services after the click', async () => {
      const open = await service.searchHybrid(options({}, { list }));
      const counts = open.facets[0].values;
      expect(counts.length).toBe(2);
      for (const { en, doc_count } of counts) {
        const query = { filters: { languages: [en] } };
        const { seen, total } = await everyPage(query, { list });
        expect(total).toBe(doc_count);
        expect(seen).toHaveLength(doc_count);
        const pins = await pinned(query, { list });
        expect(new Set(pins.map(serviceOf))).toEqual(new Set(seen));
      }
    });

    it('a need list holds only services of the list', async () => {
      const extra = {
        list,
        selectedNeeds: [NEED],
        needScores: [{ code: NEED, tier: 'tier2', score: 1, picked: true }],
      };
      const whole = await everyPage({}, extra);
      const batch = service.createTabBatch(2);
      const [, tab] = await Promise.all([
        service.searchHybrid(
          options(
            { limit: 300 },
            { ...extra, batch: { batch, party: MAIN_PARTY } },
          ),
        ),
        service.searchHybrid(
          options(
            { limit: 300 },
            {
              ...extra,
              memberNeeds: [[NEED]],
              memberStrong: true,
              batch: { batch, party: 1 },
            },
          ),
        ),
      ]);
      expect(totalOf(tab)).toBe(BEST);
      expect(whole.seen).toEqual(expect.arrayContaining(leadersOf(tab)));
      const pins = await pinned(
        {},
        { ...extra, memberNeeds: [[NEED]], memberStrong: true },
      );
      expect(new Set(pins.map(serviceOf))).toEqual(new Set(leadersOf(tab)));
    });

    it('a filter count of a need list equals its services after the click', async () => {
      const needList = (filters: Record<string, string[]> = {}) =>
        service.searchHybrid(
          options(
            { limit: 300, filters },
            {
              list,
              selectedNeeds: [NEED],
              needScores: [
                { code: NEED, tier: 'tier2', score: 1, picked: true },
              ],
              memberNeeds: [[NEED]],
              memberStrong: true,
            },
          ),
        );
      const counts = (await needList()).facets[0].values;
      expect(counts.length).toBe(2);
      for (const { en, doc_count } of counts) {
        expect(leadersOf(await needList({ languages: [en] }))).toHaveLength(
          doc_count,
        );
      }
    });

    it('names the list in the answer', async () => {
      const answer = await service.searchHybrid(options({}, { list }));
      expect(answer.list).toBe(list);
    });
  });

  it('All opens with the order of Best', async () => {
    const query = { coords: [-122, 47] };
    const best = (await everyPage(query, { list: 'best' })).seen;
    const all = (await everyPage(query, { list: 'all' })).seen;
    const inBest = new Set(best);
    expect(all.filter((key) => inBest.has(key))).toEqual(best);
  });

  it('group_by=location lists every location, and the total counts them', async () => {
    const answer = await service.searchHybrid(
      options({ limit: 300 }, { list: 'best', groupBy: 'location' }),
    );
    expect(totalOf(answer)).toBe(2 * BEST);
    expect(answer.search.hits.hits).toHaveLength(2 * BEST);
    expect(answer.groupedBy).toBeUndefined();
  });

  it('group_by=location keeps the order of the sort', async () => {
    const answer = await service.searchHybrid(
      options(
        { limit: 300, sort: 'name' },
        { list: 'best', groupBy: 'location' },
      ),
    );
    const names = answer.search.hits.hits.map((hit: any) => hit._id);
    expect(names).toEqual([...names].sort());
  });

  it('a search with a picked need and weak text keeps its one list', async () => {
    const answer = await service.searchHybrid(
      options(
        {},
        {
          list: 'all',
          fusionPlanFor: () => ({ textWeight: 0.25, cut: 'never' }),
        },
      ),
    );
    expect(index.requests.some(isEvidenceRead)).toBe(false);
    expect(answer.list).toBeUndefined();
    expect(totalOf(answer)).toBe(100);
  });

  it('the pins of the answer hold every location of the list', async () => {
    const answer = await service.searchHybrid(
      options({}, { list: 'all', withPins: true }),
    );
    expect(answer.pins).toHaveLength(2 * BEST + MORE);
  });

  describe('a named organization', () => {
    const army = services('army', 86, () => ({
      closeness: 0.5 * TOP,
      word: 200,
      org: 'The Salvation Army of Town',
    }));
    const query = { query: 'salvation army' };
    const named = (extra: any = {}) => ({
      list: 'best',
      nameWords: ['salvation', 'army'],
      needScores: [],
      ...extra,
    });

    it('keeps all its services', async () => {
      await build([...DOCS, ...army]);
      const { seen } = await everyPage(query, named());
      expect(seen.filter((key) => key.startsWith('army'))).toHaveLength(86);
    });

    it('does not count when the search has a clear need', async () => {
      await build([...DOCS, ...army]);
      const { seen } = await everyPage(
        query,
        named({ needScores: options().needScores }),
      );
      expect(seen.filter((key) => key.startsWith('army')).length).toBeLessThan(
        86,
      );
    });
  });

  it('crisis pins stay first under every sort', async () => {
    const crisis = services('line', 2, () => ({
      closeness: 0.2,
      topics: ['RP-1500'],
      meters: 9e6,
    }));
    await build([...DOCS, ...crisis]);
    for (const query of [{}, { sort: 'name' }]) {
      const answer = await service.searchHybrid(
        options(query, { list: 'best' }),
      );
      const spy = jest
        .spyOn(service as any, 'fetchCrisisPool')
        .mockResolvedValue(['line0-0', 'line1-0']);
      const withPins = await service.searchHybrid(
        options(query, {
          list: 'best',
          crisisPins: { count: 2, more: 0, pool: {} },
        }),
      );
      spy.mockRestore();
      expect(leadersOf(withPins).slice(0, 2)).toEqual(['line0', 'line1']);
      expect(totalOf(withPins)).toBe(totalOf(answer) + 2);
    }
  });

  it('a failed evidence read gives the cut of today, marked degraded and with no list name', async () => {
    index.fail = isEvidenceRead;
    const { result, degraded } = await runTrackingDegraded(() =>
      service.searchHybrid(options({}, { list: 'all' })),
    );
    expect(degraded).toBe(true);
    expect(result.list).toBeUndefined();
    expect(totalOf(result)).toBeLessThanOrEqual(100);
    expect(leadersOf(result).length).toBeGreaterThan(0);
  });

  it('Best stops at 500 services', async () => {
    await build(services('s', 620, (i) => ({ closeness: TOP - 0.00001 * i })));
    const best = await service.searchHybrid(options({}, { list: 'best' }));
    const all = await service.searchHybrid(options({}, { list: 'all' }));
    expect([totalOf(best), totalOf(all)]).toEqual([500, 620]);
  });

  it('without the tenant setting nothing reads evidence and 100 services stay', async () => {
    const answer = await service.searchHybrid(options());
    expect(index.requests.some(isEvidenceRead)).toBe(false);
    expect(answer.list).toBeUndefined();
    expect(answer.serviceTotal ?? totalOf(answer)).toBeLessThanOrEqual(100);
  });
});
