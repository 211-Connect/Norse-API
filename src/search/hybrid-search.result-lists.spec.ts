import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { HybridSearchService } from './hybrid-search.service';
import { MAIN_SEAT } from './tab-batch';
import { JUDGE_ROWS } from './internal/relevance-cutoff/fused-cut';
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
    word: i < 5 ? 9 : undefined,
  })),
  ...services('noise', 60, () => ({ closeness: 0.3 * TOP, word: 0.1 })),
];

const sizeOf = (request: any) => request.size;
const listReads = (requests: any[]) =>
  requests.filter((r) => sizeOf(r) === JUDGE_ROWS && r.stored_fields);
const JUDGES: Record<string, (request: any) => boolean> = {
  word: (r) => r.query?.bool?.should?.some((c: any) => !c.rank_feature),
  meaning: (r) =>
    r.query?.script_score?.script.source.startsWith('Math.max') === true,
  topic: (r) =>
    r.query?.script_score?.script.source.startsWith('_score') === true,
  need: (r) => r.query?.bool?.should?.some((c: any) => c.rank_feature),
};

describe('HybridSearchService - the lists Best and All', () => {
  let index: FakeHybridIndex;
  let service: HybridSearchService;

  const build = async (docs: FakeDoc[] = DOCS) => {
    index = new FakeHybridIndex(docs);
    const cache = new Map<string, unknown>();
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
            getSearchConfig: () =>
              Promise.resolve({ pinned_resources_mode: 'boost' }),
          },
        },
        {
          provide: RequestCacheService,
          useValue: {
            getOrSet: (_key: string, read: () => unknown) => read(),
            getMany: (keys: string[]) =>
              Promise.resolve(keys.map((key) => cache.get(key))),
            setMany: (entries: Record<string, unknown>) => {
              for (const entry of Object.entries(entries)) cache.set(...entry);
              return Promise.resolve();
            },
          },
        },
        { provide: MetricsService, useValue: createMetricsServiceMock() },
      ],
    }).compile();
    service = module.get(HybridSearchService);
    jest.spyOn(service, 'embedQuery').mockResolvedValue([1]);
    jest.spyOn(service as any, 'getWordRarity').mockResolvedValue({
      words: {},
      splits: [],
      typoClauses: false,
      unknown: [],
      docs: {},
    });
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
            { ...extra, batch: { batch, seat: MAIN_SEAT } },
          ),
        ),
        service.searchHybrid(
          options(
            { limit: 300 },
            {
              ...extra,
              memberNeeds: [[NEED]],
              memberStrong: true,
              batch: { batch, seat: 1 },
            },
          ),
        ),
      ]);
      expect(totalOf(tab)).toBe(BEST);
      expect(whole.seen).toEqual(expect.arrayContaining(leadersOf(tab)));
      const pins = await pinned(
        {},
        { ...extra, openTab: { memberNeeds: [[NEED]], memberStrong: true } },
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
      await build(
        DOCS.map((doc) =>
          doc.id.startsWith('best') && doc.id.endsWith('-1')
            ? { ...doc, needs: {}, facets: { languages: ['Somali'] } }
            : doc,
        ),
      );
      const counts = (await needList()).facets[0].values;
      expect(counts.map(({ en }: any) => en).sort()).toEqual([
        'Spanish',
        'Thai',
      ]);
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

  it.each([
    ['with a place', { coords: [-122, 47] }],
    ['with no place', {}],
  ])(
    'All starts with the whole Best list in the same order, %s',
    async (_, query) => {
      const best = (await everyPage(query, { list: 'best' })).seen;
      const all = (await everyPage(query, { list: 'all' })).seen;
      expect(all.length).toBeGreaterThan(best.length);
      expect(all.slice(0, best.length)).toEqual(best);
    },
  );

  it('a first search opens each document at most once, at most 250 per call', async () => {
    await service.searchHybrid(options({}, { list: 'all' }));
    const calls: string[][] = index.requests.flatMap((r) => {
      const ids = r.query?.bool?.filter?.[0]?.terms?.id;
      return ids ? [ids] : [];
    });
    const opened = calls.flat();
    expect(opened.length).toBeGreaterThan(250);
    expect(new Set(opened).size).toBe(opened.length);
    expect(Math.max(...calls.map((ids) => ids.length))).toBeLessThanOrEqual(
      250,
    );
  });

  it('group_by=location lists every location, and the total counts them', async () => {
    const answer = await service.searchHybrid(
      options({ limit: 300 }, { list: 'best', groupBy: 'location' }),
    );
    expect(totalOf(answer)).toBe(2 * BEST);
    expect(answer.search.hits.hits).toHaveLength(2 * BEST);
    expect(answer.groupedBy).toBeUndefined();
  });

  it('group_by=location: a filter count equals the locations after the click', async () => {
    const search = (filters = {}) =>
      service.searchHybrid(
        options({ limit: 300, filters }, { list: 'best', groupBy: 'location' }),
      );
    const counts = (await search()).facets[0].values;
    expect(counts.length).toBe(2);
    for (const { en, doc_count } of counts) {
      expect(totalOf(await search({ languages: [en] }))).toBe(doc_count);
    }
  });

  it('filter counts that Elasticsearch read in part are not shown or cached', async () => {
    index.partial = (request) =>
      request.docvalue_fields?.includes('facets.languages.keyword');
    const { result, degraded } = await runTrackingDegraded(() =>
      service.searchHybrid(options({}, { list: 'best' })),
    );
    expect(result.facets).toEqual([]);
    expect(degraded).toBe(true);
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
          fusion: { plan: { textWeight: 0.25, cut: 'never' } },
        },
      ),
    );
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

    it('keeps all its services when only the text with the place names it', async () => {
      await build([...DOCS, ...army]);
      const { seen } = await everyPage(
        { query: 'army' },
        named({
          nameWords: ['army'],
          nameWordsWithPlace: ['salvation', 'army', 'town'],
        }),
      );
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

    it('drops a pin that cannot be checked against the filter', async () => {
      await build([...DOCS, ...army]);
      const check = (service as any).matchingIds.bind(service);
      const isArmy = (id: string) => id.startsWith('army');
      jest
        .spyOn(service as any, 'matchingIds')
        .mockImplementation((args: any) =>
          args.ids.length > 0 && args.ids.every(isArmy)
            ? Promise.reject(new Error('down'))
            : check(args),
        );
      const { result, degraded } = await runTrackingDegraded(() =>
        service.searchHybrid(
          options(
            { ...query, filters: { languages: ['Thai'] } },
            named({
              fusion: { plan: { textWeight: 0.25, cut: 'never' } },
            }),
          ),
        ),
      );
      expect(degraded).toBe(true);
      expect(leadersOf(result).length).toBeGreaterThan(0);
      expect(leadersOf(result).filter(isArmy)).toEqual([]);
    });

    describe.each([
      ['with a cut', {}],
      ['with no cut', { fusion: { plan: { textWeight: 0.25, cut: 'never' } } }],
    ])('%s, under a filter', (_name, plan) => {
      const thaiArmy = army.map((doc, i) => ({
        ...doc,
        facets: { languages: [i < 1 ? 'Thai' : 'Spanish'] },
      }));
      const languages = (value: string) => ({
        ...query,
        filters: { languages: [value] },
      });
      const armyOf = (keys: string[]) =>
        [...new Set(keys)].filter((key) => key.startsWith('army')).sort();

      beforeEach(() => build([...DOCS, ...thaiArmy]));

      it.each(['service', 'location'])(
        'shows none of its services when none passes, group_by=%s',
        async (groupBy) => {
          const answer = await service.searchHybrid(
            options(
              languages('Klingon'),
              named({ ...plan, groupBy, withPins: true }),
            ),
          );
          expect(leadersOf(answer)).toEqual([]);
          expect(totalOf(answer)).toBe(0);
          expect(answer.pins).toEqual([]);
        },
      );

      it('shows only its services that pass, on the cards and the map', async () => {
        const extra = named(plan);
        const { seen } = await everyPage(languages('Thai'), extra);
        expect(armyOf(seen)).toEqual(['army0']);
        const pins = await pinned(languages('Thai'), extra);
        expect(armyOf(pins.map(serviceOf))).toEqual(['army0']);
      });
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

  describe('crisis pins without a list', () => {
    const PINS = ['line2-0', 'line0-0', 'line1-0'];
    const crisisPins = { count: 3, more: 7, pool: {} };
    const idsOf = (answer: any): string[] =>
      answer.search.hits.hits.map((hit: any) => hit._id);

    beforeEach(async () => {
      await build([
        ...DOCS.slice(0, 40).map((doc) => ({ ...doc, org: 'Alpha' })),
        ...services('line', 5, () => ({
          closeness: 0.2,
          org: 'Zeta',
          meters: 9e6,
        })),
      ]);
      jest
        .spyOn(service as any, 'fetchCrisisPool')
        .mockResolvedValue([...PINS, 'line3-0', 'line4-0']);
    });

    const noText = { query: '', relevance_cutoff: 'off' };
    const off = { relevance_cutoff: 'off' };
    const point = { coords: [-122, 47] };
    const cases: [string, any, any][] = [
      ['no text', noText, {}],
      ['no text, a point', { ...noText, ...point }, {}],
      ['no text, a region', noText, { area: { regionIds: ['r1'] } }],
      ['no text, sort by name', { ...noText, sort: 'name' }, {}],
      ['no text, one row per location', noText, { groupBy: 'location' }],
      ['no text, picked needs', noText, { selectedNeeds: [NEED] }],
      [
        'no text, picked needs, sort by name',
        { ...noText, sort: 'name' },
        { selectedNeeds: [NEED] },
      ],
      ['cut off', off, {}],
      ['cut off, sort by name', { ...off, sort: 'name' }, {}],
      ['cut off, sort by organization', { ...off, sort: 'organization' }, {}],
      ['cut off, sort by distance', { ...off, ...point, sort: 'distance' }, {}],
      [
        'cut off, sort by name, one row per location',
        { ...off, sort: 'name' },
        { groupBy: 'location' },
      ],
      [
        'cut off, sort by name, a filter that the pins fail',
        { ...off, sort: 'name', filters: { languages: ['Spanish'] } },
        {},
      ],
    ];

    it.each(cases)(
      '%s: they lead the first page in their own order, and the rest keeps its order',
      async (_name, query, extra) => {
        const plain = await service.searchHybrid(
          options({ ...query, limit: 100 }, extra),
        );
        const answer = await service.searchHybrid(
          options({ ...query, limit: 100 }, { ...extra, crisisPins }),
        );
        expect(idsOf(answer).slice(0, 3)).toEqual(PINS);
        expect(answer.crisisPinned).toEqual(PINS);
        expect(answer.crisisMore?.map((hit) => hit._id)).toEqual([
          'line3-0',
          'line4-0',
        ]);
        const notPinned = (id: string) => !PINS.includes(id);
        expect(idsOf(answer).filter(notPinned)).toEqual(
          idsOf(plain).filter(notPinned),
        );
        expect(answer.search.hits.max_score).toBeNull();
      },
    );

    it.each(cases)(
      '%s: the pages hold each row once',
      async (_name, query, extra) => {
        const seen: string[] = [];
        for (let page = 1; page <= 20; page++) {
          const rows = idsOf(
            await service.searchHybrid(
              options({ ...query, page, limit: 7 }, { ...extra, crisisPins }),
            ),
          );
          if (rows.length === 0) break;
          seen.push(...rows);
        }
        expect(seen.slice(0, 3)).toEqual(PINS);
        expect(new Set(seen).size).toBe(seen.length);
      },
    );

    it('shows the sort values of the asked order only', async () => {
      const query = { ...noText, ...point, sort: 'distance' };
      const plain = await service.searchHybrid(options(query));
      const answer = await service.searchHybrid(options(query, { crisisPins }));
      const best = (from: any) =>
        from.search.hits.hits.find((hit: any) => hit._id === 'best0-0');
      expect(best(answer).sort).toEqual(best(plain).sort);
      expect(answer.search.hits.hits[0].sort).toEqual([9e6]);
    });

    it('a search without a crisis sends the request of before', async () => {
      await service.searchHybrid(options(noText));
      const page = index.requests.find((request) => request.size === 25);
      expect(page.query).toHaveProperty('bool');
      expect(page.sort).toEqual([
        { pinned: 'desc' },
        { priority: 'desc' },
        { 'organization.name.lc': { order: 'asc' } },
        { 'name.lc': { order: 'asc' } },
        { service_at_location_id: { order: 'asc' } },
      ]);
    });
  });

  describe('crisis services only', () => {
    const crisisPins = { count: 3, pool: {}, only: true };
    const weakText = {
      emptyUnder: { keyword_top: Infinity, vector_top: Infinity },
    };

    beforeEach(async () => {
      await build([
        ...DOCS,
        ...services('line', 3, () => ({ closeness: 0.2, meters: 9e6 }), 2),
      ]);
      jest
        .spyOn(service as any, 'fetchCrisisPool')
        .mockResolvedValue(['line1-0', 'line0-0']);
    });

    it.each([
      ['relevance', {}],
      ['name', { sort: 'name' }],
      ['distance', { sort: 'distance', coords: [-122, 47] }],
    ])(
      'sort %s: the list holds the crisis services and nothing else, on every page',
      async (_name, query) => {
        const { seen, total } = await everyPage(
          { ...query, limit: 1 },
          { list: 'best', crisisPins },
        );
        expect(seen).toEqual(['line1', 'line0']);
        expect(total).toBe(2);
      },
    );

    it('a crisis pool with no service gives an empty list', async () => {
      jest.spyOn(service as any, 'fetchCrisisPool').mockResolvedValue([]);
      const answer = await service.searchHybrid(
        options({}, { list: 'best', crisisPins }),
      );
      expect(leadersOf(answer)).toEqual([]);
      expect(totalOf(answer)).toBe(0);
    });

    it('the pins of a search with no results hold the same services', async () => {
      const pins = await pinned(
        {},
        { list: 'best', ...weakText, crisisPinsWhenEmpty: crisisPins },
      );
      expect(new Set(pins.map(serviceOf))).toEqual(new Set(['line0', 'line1']));
    });

    it.each([
      ['with no service', [], false],
      ['that cannot be read', null, true],
    ])('a crisis pool %s gives no pins', async (_name, pool, lost) => {
      jest.spyOn(service as any, 'fetchCrisisPool').mockResolvedValue(pool);
      const { result, degraded } = await runTrackingDegraded(() =>
        pinned(
          {},
          { list: 'best', ...weakText, crisisPinsWhenEmpty: crisisPins },
        ),
      );
      expect(result).toEqual([]);
      expect(degraded).toBe(lost);
    });

    it('a page with its pins holds the crisis services only', async () => {
      const page = async (pool: string[]) => {
        jest.spyOn(service as any, 'fetchCrisisPool').mockResolvedValue(pool);
        const { pins } = await service.searchHybrid(
          options({}, { list: 'best', crisisPins, withPins: true }),
        );
        return new Set(pins?.map(({ id }) => serviceOf(id)));
      };
      expect(await page(['line1-0', 'line0-0'])).toEqual(
        new Set(['line0', 'line1']),
      );
      expect(await page([])).toEqual(new Set());
    });

    it('the pins of a search with results do not change', async () => {
      const plain = await pinned({}, { list: 'best' });
      const pins = await pinned(
        {},
        {
          list: 'best',
          emptyUnder: { keyword_top: 0, vector_top: 0 },
          crisisPinsWhenEmpty: crisisPins,
        },
      );
      expect(pins).toEqual(plain);
    });

    it('the pins of a weak text keep the list when crisis services lead it', async () => {
      const led = { list: 'best', crisisPins: { count: 3, pool: {} } } as const;
      expect(await pinned({}, { ...led, ...weakText })).toEqual(
        await pinned({}, led),
      );
      expect(await pinned({}, led)).not.toEqual([]);
    });

    it('the pins of a search with no results and no danger question stay empty', async () => {
      expect(await pinned({}, { list: 'best', ...weakText })).toEqual([]);
    });
  });

  it.each([
    [
      'keeps the crisis pins',
      { count: 2, more: 0, pool: {} },
      ['line0', 'line1'],
    ],
    ['leaves an empty page', undefined, []],
  ])(
    'a filter that empties the list %s',
    async (_name, crisisPins, expected) => {
      await build([
        ...DOCS,
        ...services('line', 2, () => ({ closeness: 0.2, meters: 9e6 })),
      ]);
      jest
        .spyOn(service as any, 'fetchCrisisPool')
        .mockResolvedValue(['line0-0', 'line1-0']);
      const answer = await service.searchHybrid(
        options(
          { filters: { languages: ['Klingon'] } },
          { list: 'best', ...(crisisPins && { crisisPins }) },
        ),
      );
      expect(leadersOf(answer)).toEqual(expected);
      expect(totalOf(answer)).toBe(expected.length);
    },
  );

  describe('a filter that the first location of a service fails', () => {
    const LOCATIONS = 9;
    const filtered = { filters: { languages: ['Hmong'] }, coords: [-122, 47] };
    const extra = { list: 'best', groupBy: 'location' };
    beforeEach(() =>
      build([
        ...DOCS,
        ...services(
          'wide',
          1,
          () => ({ closeness: TOP, word: 5, needs: { [NEED]: 0.95 } }),
          LOCATIONS,
        ).map((doc, copy) => ({
          ...doc,
          facets: { languages: [copy === 0 ? 'Thai' : 'Hmong'] },
        })),
      ]),
    );

    it('keeps every location that passes it', async () => {
      const answer = await service.searchHybrid(options(filtered, extra));
      expect(totalOf(answer)).toBe(LOCATIONS - 1);
    });

    it.each([0, 1])(
      'keeps them on the pins with followers_per_service=%i',
      async (followers_per_service) => {
        const pins = await pinned(
          { ...filtered, followers_per_service },
          { list: 'best' },
        );
        expect(pins).toHaveLength(LOCATIONS - 1);
      },
    );
  });

  it('group_by=location: a failed read of the locations keeps the services', async () => {
    jest
      .spyOn(service as any, 'matchingIds')
      .mockRejectedValue(new Error('down'));
    const { result, degraded } = await runTrackingDegraded(() =>
      service.searchHybrid(
        options({ limit: 300 }, { list: 'best', groupBy: 'location' }),
      ),
    );
    expect(degraded).toBe(true);
    expect(totalOf(result)).toBe(BEST);
  });

  it('a failed narrowing keeps the crisis pins that fail the filter', async () => {
    await build([
      ...DOCS,
      ...services('line', 2, () => ({ closeness: 0.2, meters: 9e6 })),
    ]);
    jest
      .spyOn(service as any, 'fetchCrisisPool')
      .mockResolvedValue(['line0-0', 'line1-0']);
    jest
      .spyOn(service as any, 'matchingIds')
      .mockRejectedValue(new Error('down'));
    const answer = await service.searchHybrid(
      options(
        { filters: { languages: ['Spanish'] } },
        { list: 'best', crisisPins: { count: 2, more: 0, pool: {} } },
      ),
    );
    expect(leadersOf(answer).slice(0, 2)).toEqual(['line0', 'line1']);
  });

  it('a failed narrowing gives the cut of today, never the uncut set under a list name', async () => {
    jest
      .spyOn(service as any, 'matchingIds')
      .mockRejectedValue(new Error('down'));
    const { result, degraded } = await runTrackingDegraded(() =>
      service.searchHybrid(
        options({ filters: { languages: ['Spanish'] } }, { list: 'all' }),
      ),
    );
    expect(degraded).toBe(true);
    expect(result).not.toHaveProperty('list');
  });

  describe('a judge that is', () => {
    const answerWith = async (list = 'best') =>
      runTrackingDegraded(() => service.searchHybrid(options({}, { list })));

    it.each(Object.keys(JUDGES))(
      'failed (%s) gives 100 services, marked degraded and with no list name',
      async (judge) => {
        index.fail = (r) => sizeOf(r) === JUDGE_ROWS && JUDGES[judge](r);
        const { result, degraded } = await answerWith();
        expect(degraded).toBe(true);
        expect(result.list).toBeUndefined();
        expect(totalOf(result)).toBe(100);
      },
    );

    it('partial counts as failed', async () => {
      index.partial = (r) => sizeOf(r) === JUDGE_ROWS && JUDGES.need(r);
      const { result, degraded } = await answerWith();
      expect(degraded).toBe(true);
      expect(result.list).toBeUndefined();
    });

    it('failed before it starts (the topic lookup) counts as failed', async () => {
      index.failTopics = true;
      const { result, degraded } = await answerWith();
      expect(degraded).toBe(true);
      expect(result.list).toBeUndefined();
      expect(totalOf(result)).toBe(100);
    });

    it('silent gives a normal list', async () => {
      const { result, degraded } = await runTrackingDegraded(() =>
        service.searchHybrid(options({}, { list: 'all', needScores: [] })),
      );
      expect(degraded).toBe(false);
      expect(result.list).toBe('all');
      expect(totalOf(result)).toBe(BEST + MORE);
    });

    it('full counts a service it does not hold with its lowest closeness', async () => {
      await build(
        services('s', JUDGE_ROWS + 200, (i) => ({
          closeness: i < JUDGE_ROWS ? TOP : 0.9 * TOP,
          word: i < JUDGE_ROWS ? undefined : 5,
        })),
      );
      const { result } = await answerWith('all');
      expect(totalOf(result)).toBe(JUDGE_ROWS + 200);
    });
  });

  it('no request after the judges decides who is in the list', async () => {
    await service.searchHybrid(options({ limit: 5 }, { list: 'all' }));
    const after = index.requests.slice(
      index.requests.lastIndexOf(listReads(index.requests).pop()) + 1,
    );
    const named = (r: any) =>
      /"(ids|service\.name\.raw)":|location\.point/.test(
        JSON.stringify(r.query),
      );
    expect(after.length).toBeGreaterThan(0);
    expect(after.filter((r) => !named(r))).toEqual([]);
  });

  it('every judge reads the same number of rows and no stored document', async () => {
    await service.searchHybrid(options({}, { list: 'all' }));
    const judges = Object.values(JUDGES).map((is) =>
      listReads(index.requests).filter(is),
    );
    expect(judges.map((reads) => reads.length)).toEqual([1, 1, 1, 1]);
    for (const [read] of judges) expect(read._source).toBe(false);
  });

  it('a document written between two reads is left out, and the answer is not cached', async () => {
    const { search } = index;
    jest
      .spyOn((service as any).elasticsearchService, 'search')
      .mockImplementation(async (request: any) => {
        const answer = await search(request);
        if (request.query?.bool?.filter?.[0]?.terms?.id) {
          answer.hits.hits = answer.hits.hits.filter(
            (hit: any) => hit._id !== 'best0-0',
          );
        }
        return answer;
      });
    const { result, degraded } = await runTrackingDegraded(() =>
      service.searchHybrid(options({ limit: 300 }, { list: 'best' })),
    );
    const ids = result.search.hits.hits.map((hit: any) => hit._id);
    expect(ids).toContain('best0-1');
    expect(ids).not.toContain('best0-0');
    expect(degraded).toBe(true);
  });

  it('a second search opens no document for its service keys', async () => {
    const opened = () =>
      index.requests.filter(
        (r) => Array.isArray(r._source) && r._source.includes('service_id'),
      ).length;
    await service.searchHybrid(options({}, { list: 'best' }));
    const first = opened();
    expect(first).toBeGreaterThan(0);
    await service.searchHybrid(options({}, { list: 'all' }));
    expect(opened()).toBe(first);
  });

  it('a service that is not open to the person moves down, with no read of its own', async () => {
    const card = ['E-VET'];
    await build(
      DOCS.map((doc) => (doc.service === 'best1' ? { ...doc, card } : doc)),
    );
    const placeFor = async (values: string[]) => {
      const { result, degraded } = await runTrackingDegraded(() =>
        service.searchHybrid(
          options({}, { list: 'best', eligibility: { values } }),
        ),
      );
      expect(degraded).toBe(false);
      return leadersOf(result).indexOf('best1');
    };
    expect(await placeFor([])).toBeGreaterThan(await placeFor(['E-VET']));
    const cardReads = index.requests.filter(
      (r) =>
        JSON.stringify(r._source ?? '').includes('elig_restrictions') &&
        !JSON.stringify(r._source).includes('service_id'),
    );
    expect(cardReads).toEqual([]);
  });

  it.each(['best', 'all'])(
    'a second search reads the same list %s from the stored need list',
    async (list) => {
      await build([
        ...services('top', 30, () => ({ closeness: TOP })),
        ...services('tagged', 60, (i) => ({
          closeness: 0.85 * TOP,
          needs: { [NEED]: 0.95 },
          card: i % 2 ? ['E-VET'] : undefined,
        })),
      ]);
      const search = async () =>
        leadersOf(
          await service.searchHybrid(
            options(
              { limit: 300 },
              {
                list,
                memberNeeds: [[NEED]],
                memberStrong: true,
                eligibility: { values: [] },
              },
            ),
          ),
        );
      const first = await search();
      expect(first).toHaveLength(60);
      expect(await search()).toEqual(first);
    },
  );

  it('a location that no judge returned is on the map and can be the nearest', async () => {
    const far = services('far', JUDGE_ROWS, () => ({
      closeness: TOP,
      meters: 90_000,
    }));
    const near = { ...far[0], id: 'far0-near', closeness: 0.1, meters: 10 };
    await build([...far, near]);
    const query = { coords: [-122, 47] };
    const answer = await service.searchHybrid(
      options({ ...query, limit: 500 }, { list: 'best', needScores: [] }),
    );
    const ids = answer.search.hits.hits.map((hit: any) => hit._id);
    expect(ids).toContain('far0-near');
    expect(ids).not.toContain('far0-0');
    expect(await pinned(query, { list: 'best', needScores: [] })).toContain(
      'far0-near',
    );
  });

  describe('All opens with the Best list when', () => {
    const orders = async (query: any, extra: any) => {
      const best = (await everyPage(query, { ...extra, list: 'best' })).seen;
      const all = (await everyPage(query, { ...extra, list: 'all' })).seen;
      return { best, all };
    };
    const place = { coords: [-122, 47], distance: 10 };
    const gate = (ids: string[]) =>
      jest
        .spyOn(service as any, 'fetchPinnedGate')
        .mockImplementation((args: any) => {
          for (const id of ids) args.keysOut.set(id, serviceOf(id));
          return Promise.resolve({ ids });
        });

    it.each([
      ['an extra service is near', () => undefined],
      ['a tenant pin is between the two lines', () => gate(['more7-0'])],
      ['a tenant pin is in Best', () => gate(['best9-0'])],
      ['a far pin moves back', () => gate(['best128-0', 'more3-0'])],
    ])('%s', async (_name, arrange) => {
      await build(
        DOCS.map((doc) => ({
          ...doc,
          meters: doc.service.startsWith('more')
            ? 5
            : doc.service === 'best128'
              ? 900_000
              : doc.meters,
        })),
      );
      arrange();
      const { best, all } = await orders(place, {});
      expect(best).toHaveLength(BEST);
      expect(all).toHaveLength(BEST + MORE);
      expect(all.slice(0, BEST)).toEqual(best);
    });

    it('every signal differs from service to service', async () => {
      const mixed = (i: number, n: number) => (i * 7919 + n * 104729) % 101;
      await build(
        services('s', 400, (i) => ({
          closeness: (0.8 + mixed(i, 1) / 505) * TOP,
          word: mixed(i, 2) > 60 ? mixed(i, 3) : undefined,
          topics: mixed(i, 4) > 70 ? ['T-1'] : [],
          needs: mixed(i, 5) > 80 ? { [NEED]: 0.95 } : {},
          meters: 100 + mixed(i, 6) ** 2 * 40,
        })),
      );
      const { best, all } = await orders(place, {});
      expect(best.length).toBeGreaterThan(20);
      expect(all.length).toBeGreaterThan(best.length + 20);
      expect(all.slice(0, best.length)).toEqual(best);
    });

    it('a filter narrows both', async () => {
      const { best, all } = await orders(
        { ...place, filters: { languages: ['Spanish'] } },
        {},
      );
      expect(all.slice(0, best.length)).toEqual(best);
      expect(all.length).toBeGreaterThan(best.length);
    });
  });

  it('Best stops at 500 services', async () => {
    await build(services('s', 620, (i) => ({ closeness: TOP - 0.00001 * i })));
    const best = await service.searchHybrid(options({}, { list: 'best' }));
    const all = await service.searchHybrid(options({}, { list: 'all' }));
    expect([totalOf(best), totalOf(all)]).toEqual([500, 620]);
  });

  it('relevance_cutoff=off keeps the 100 services of today', async () => {
    const answer = await service.searchHybrid(
      options({ relevance_cutoff: 'off' }),
    );
    expect(listReads(index.requests)).toEqual([]);
    expect(answer.list).toBeUndefined();
    expect(new Set(leadersOf(answer)).size).toBeLessThanOrEqual(100);
    expect(answer.serviceTotal).toBeLessThanOrEqual(100);
  });

  it('a search that names no list gets Best', async () => {
    const answer = await service.searchHybrid(options());
    expect(answer.list).toBe('best');
  });
});
