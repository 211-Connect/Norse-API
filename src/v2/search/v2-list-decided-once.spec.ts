import { TaxonomyService } from 'src/taxonomy/taxonomy.service';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { noteDegraded } from 'src/common/degraded/degraded-scope';
import { HeadersDto } from 'src/common/dto/headers.dto';
import { isMarkedNotStorable } from 'src/common/interceptors/cdn-cache-control.interceptor';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { TenantConfigService } from 'src/cms-config/tenant-config.service';
import { MetricsService } from 'src/metrics/metrics.service';
import { RegionReachService, RegionService } from 'src/region/internal';
import { HybridSearchService } from 'src/search/hybrid-search.service';
import { FakeDoc, FakeHybridIndex } from 'src/search/testing/fake-hybrid-index';
import { V2SearchQueryDto } from './dto/v2-search-query.dto';
import { SearchClassificationClient } from './search-classification.client';
import { TypedTownService } from './typed-town/typed-town.service';
import { V2AnswerCache } from './v2-answer-cache';
import { UnderstandingService } from './understanding/understanding.service';
import { V2SearchService } from './v2-search.service';

const headers = {
  'x-tenant-id': 'tenant-a',
  'accept-language': 'en',
} as HeadersDto;

const NEED = 'N-FOD-01';
const HOUSING = 'N-HOU-02';
const BEST = 130;
const PAGES = [1, 2, 3, 4, 5, 6];

const DOCS: FakeDoc[] = [
  ...Array.from({ length: BEST }, (_, i) =>
    [0, 1].map((copy) => ({
      id: `best${i}-${copy}`,
      service: `best${i}`,
      closeness: 0.8 - 0.0001 * i,
      word: i % 2 ? 3 : undefined,
      needs: { [NEED]: 0.95, ...(i % 3 === 0 && { [HOUSING]: 0.9 }) },
      facets: { languages: (i + copy) % 2 ? ['Spanish'] : ['English'] },
      org: i % 10 === 0 ? 'Harbor House' : undefined,
      meters: 1000 + 10 * i + copy,
    })),
  ).flat(),
  ...Array.from({ length: 60 }, (_, i) => ({
    id: `noise${i}-0`,
    service: `noise${i}`,
    closeness: 0.2,
    word: 0.1,
  })),
];

/** The fake index computes no aggregations; a count read with none is incomplete. */
const COUNTED = {
  need_counts: { buckets: [] },
  tenant_needs: { with_needs: { doc_count: 1 } },
};

const classified = (emergency = 0.001) => ({
  signals: {
    needs: { status: 'ok', scores: { [NEED]: 0.99 } },
    emergency: { status: 'ok', score: emergency, floor_hit: false },
  },
  scores: { [NEED]: 0.99 },
  modelVersion: 'mv-1',
  eligibility: { status: 'unknown', cause: 'missing' },
});

const classifierDown = {
  signals: { needs: { status: 'error' }, emergency: { status: 'error' } },
  scores: {},
  modelVersion: null,
  eligibility: { status: 'unknown', cause: 'failed' },
};

const timeout = () =>
  Object.assign(new Error('Request timed out'), { name: 'TimeoutError' });

const JUDGES = [
  'hybrid_rrf_keyword',
  'hybrid_rrf_vector',
  'hybrid_rrf_taxonomy',
  'hybrid_rrf_need',
];

describe('v2 search: a list is decided once and every page is a slice of it', () => {
  const down = new Set<string>();
  const downAfterFirst = new Set<string>();
  const calls: string[] = [];
  const classify = jest.fn();
  const stored = new Map<string, string>();
  const listWrites: string[] = [];
  let docs = DOCS;
  let redisDown = false;
  let cardsCutShort = false;
  let cardsGone = false;
  let townLookup: 'ok' | 'failed' | 'unsure' = 'ok';
  const requests: unknown[] = [];
  const searchPins = jest.fn();
  let embeddingDown = false;
  const spokane = {
    id: 'place:5367000',
    name: 'Spokane',
    state: 'WA',
    type: 'place',
    centroid: { lat: 47.66, lng: -117.43 },
  };
  const spokaneTown = () => {
    if (townLookup !== 'ok') noteDegraded();
    const resolution = {
      ok: { kind: 'apply', region: spokane, matched_text: 'spokane' },
      failed: { kind: 'none', failed: true },
      unsure: { kind: 'offer', reason: 'weak_match', options: [] },
    }[townLookup];
    return {
      quick: Promise.resolve([]),
      places: Promise.resolve([]),
      outcome: Promise.resolve(resolution),
    };
  };
  const metrics = new MetricsService();
  const observe = metrics.observeDownstream.bind(metrics);
  jest
    .spyOn(metrics, 'observeDownstream')
    .mockImplementation((dependency, operation, run, outcome) => {
      const isDown =
        down.has(operation) ||
        (downAfterFirst.has(operation) && calls.includes(operation));
      calls.push(operation);
      return observe(
        dependency,
        operation,
        isDown ? () => Promise.reject(timeout()) : run,
        outcome,
      );
    });

  beforeEach(() => {
    down.clear();
    downAfterFirst.clear();
    calls.length = 0;
    listWrites.length = 0;
    stored.clear();
    docs = DOCS;
    redisDown = false;
    cardsCutShort = false;
    cardsGone = false;
    townLookup = 'ok';
    requests.length = 0;
    embeddingDown = false;
    searchPins.mockReset().mockResolvedValue({ total: 0, pins: [] });
    classify.mockReset().mockResolvedValue(classified());
  });

  const requestCache = {
    getOrSet: (_key: string, read: () => unknown) => read(),
    getMany: async (keys: string[]) => {
      if (redisDown) return keys.map(() => undefined);
      return keys.map((key) =>
        stored.has(key) ? JSON.parse(stored.get(key)!) : undefined,
      );
    },
    setMany: async (entries: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(entries)) {
        if (key.startsWith('list-order:')) listWrites.push(key);
        if (!redisDown) stored.set(key, JSON.stringify(value));
      }
    },
  };

  const build = async () => {
    const index = new FakeHybridIndex(docs);
    const tenantConfig = {
      getFacets: () =>
        Promise.resolve([{ facet: 'languages', name: 'Languages' }]),
      getSearchConfig: () => Promise.resolve({}),
    };
    const settings: Record<string, string> = {
      EMBEDDING_BASE_URL: 'https://embed.example',
      EMBEDDING_MODEL: 'model-x',
      RUNPOD_API_KEY: 'key',
      NEED_BOOST_ENABLED: 'true',
      V2_REGION_DISTANCE: 'false',
    };
    const config = { get: (key: string) => settings[key] };
    const module = await Test.createTestingModule({
      providers: [
        HybridSearchService,
        {
          provide: ElasticsearchService,
          useValue: {
            search: async (request: any) => {
              requests.push(request);
              const answer = await index.search(request);
              if (cardsGone && request.track_total_hits === true) {
                return { ...answer, hits: { ...answer.hits, hits: [] } };
              }
              if (cardsCutShort && request.track_total_hits === true) {
                return { ...answer, timed_out: true };
              }
              return request.aggs?.need_counts
                ? { ...answer, aggregations: COUNTED }
                : answer;
            },
            count: () => Promise.resolve({ count: 0 }),
            indices: { existsAlias: () => Promise.resolve(false) },
          },
        },
        { provide: ConfigService, useValue: config },
        { provide: TenantConfigService, useValue: tenantConfig },
        { provide: RequestCacheService, useValue: requestCache },
        { provide: MetricsService, useValue: metrics },
      ],
    }).compile();
    const hybrid = module.get(HybridSearchService);
    jest.spyOn(hybrid, 'searchPins').mockImplementation(searchPins);
    jest
      .spyOn(hybrid, 'embedQuery')
      .mockImplementation(() =>
        embeddingDown ? Promise.reject(timeout()) : Promise.resolve([1]),
      );
    jest.spyOn(hybrid as any, 'getWordRarity').mockResolvedValue({
      words: {},
      splits: [],
      typoClauses: false,
      unknown: [],
      docs: {},
    });
    for (const level of ['log', 'warn'] as const) {
      jest
        .spyOn((hybrid as any).logger, level)
        .mockImplementation(() => undefined);
    }
    const typedTown = {
      tenantPlaces: () => Promise.resolve({ states: [], cityDocs: new Map() }),
      begin: spokaneTown,
    } as unknown as TypedTownService;
    return new V2SearchService(
      new UnderstandingService(
        { classify } as unknown as SearchClassificationClient,
        hybrid,
        typedTown,
        {
          namesOfCodes: () => Promise.resolve([]),
        } as unknown as TaxonomyService,
      ),
      hybrid,
      tenantConfig as unknown as TenantConfigService,
      {
        getSummaries: () => Promise.resolve([spokane]),
      } as unknown as RegionService,
      {
        outline: () => Promise.resolve(undefined),
        core: () => Promise.resolve(undefined),
        reach: () => Promise.resolve(undefined),
      } as unknown as RegionReachService,
      config as unknown as ConfigService,
      new V2AnswerCache(
        requestCache as unknown as RequestCacheService,
        metrics,
      ),
      metrics,
      typedTown,
    );
  };

  const pageQuery = (page: number, over: Record<string, unknown>) =>
    Object.assign(new V2SearchQueryDto(), {
      query: 'food shelf',
      page,
      limit: 25,
      filters: {},
      distance: 0,
      taxonomy: [],
      clarify: 'auto',
      group_by: 'service',
      autocorrect: 'off',
      town: 'off',
      relevance_cutoff: 'on',
      ...over,
    });

  const searchPage = async (
    page: number,
    over: Record<string, unknown> = {},
  ): Promise<any> => {
    const service = await build();
    calls.length = 0;
    return service.search({ headers, query: pageQuery(page, over) });
  };

  const leadersOf = (answer: any): any[] =>
    answer.search.hits.hits.filter((hit: any) => !hit.folded);
  const servicesOf = (answer: any): string[] =>
    leadersOf(answer).map((hit) => hit._source.service_id);
  const withoutTime = (answer: any) => ({
    ...answer,
    search: { ...answer.search, took: 0 },
  });
  const judged = () => calls.filter((call) => JUDGES.includes(call));
  const savedLists = () =>
    [...stored.keys()].filter((key) => key.startsWith('list-order:'));

  const walk = async (over: Record<string, unknown> = {}) => {
    const seen: string[] = [];
    for (const page of PAGES) {
      seen.push(...servicesOf(await searchPage(page, over)));
    }
    return seen;
  };

  it('pages 2 to 6 need no judge, copies read or classifier', async () => {
    const first = servicesOf(await searchPage(1));
    for (const op of [
      ...JUDGES,
      'hybrid_document_facts',
      'hybrid_rrf_copies',
    ]) {
      down.add(op);
    }
    classify.mockResolvedValue(classifierDown);
    const seen = [...first];
    for (const page of PAGES.slice(1)) {
      const answer = await searchPage(page);
      expect(answer).not.toHaveProperty('partial');
      expect(isMarkedNotStorable(answer)).toBe(true);
      expect(judged()).toEqual([]);
      seen.push(...servicesOf(answer));
    }
    expect(seen).toHaveLength(BEST);
    expect(new Set(seen).size).toBe(BEST);
  });

  const needs = { needs: [NEED, 'N-HOU'] };
  const coords = [-122, 47];

  it.each<[string, Record<string, unknown>]>([
    ['plain', {}],
    ['filters set', { filters: { languages: 'Spanish' } }],
    ['sort=distance', { sort: 'distance', coords, distance: 25 }],
    ['sort=name', { sort: 'name', coords, distance: 25 }],
    ['group_by=location', { group_by: 'location' }],
    [
      'group_by=location with a filter and sort=name',
      { group_by: 'location', sort: 'name', filters: { languages: 'Spanish' } },
    ],
    ['include_pins', { include_pins: 'true' }],
    [
      'include_pins with a filter',
      { include_pins: 'true', filters: { languages: 'Spanish' } },
    ],
    ['needs with tabs', { ...needs, tabs: 'need' }],
    ['one need tab', { ...needs, need_tab: 'N-FOD' }],
    ['the list All', { relevance_cutoff: 'loose' }],
    ['a named organization', { query: 'harbor house' }],
    ['one follower per service', { followers_per_service: 1 }],
  ])('page 2 from the saved list is page 2 decided: %s', async (_n, over) => {
    const fresh = await searchPage(2, over);
    expect(servicesOf(fresh).length).toBeGreaterThan(0);
    stored.clear();
    await searchPage(1, over);
    const saved = await searchPage(2, over);
    expect(judged()).toEqual([]);
    expect(withoutTime(saved)).toEqual(withoutTime(fresh));
  });

  it('another limit slices the same order', async () => {
    const order = await walk();
    const answer = await searchPage(3, { limit: 10 });
    expect(judged()).toEqual([]);
    expect(servicesOf(answer)).toEqual(order.slice(20, 30));
  });

  it('the card read is cut short on page 2 of a saved list: 503', async () => {
    await searchPage(1);
    cardsCutShort = true;
    await expect(searchPage(2)).rejects.toThrow(ServiceUnavailableException);
  });

  it('the card read is rejected on page 2 of a saved list: 503', async () => {
    await searchPage(1);
    down.add('hybrid_search');
    await expect(searchPage(2)).rejects.toThrow(ServiceUnavailableException);
  });

  it('the card read is rejected on page 1: the error, as before', async () => {
    down.add('hybrid_search');
    await expect(searchPage(1)).rejects.toThrow('Request timed out');
  });

  it.each([
    ['leader', (hit: any) => !hit.folded, 24, 2],
    ['follower', (hit: any) => hit.folded, 25, 1],
  ])(
    'a deleted %s: 200, one card short',
    async (_name, pick, services, gone) => {
      const healthy = await searchPage(2);
      stored.clear();
      await searchPage(1);
      const deleted = healthy.search.hits.hits.find(pick)._id;
      docs = DOCS.filter((doc) => doc.id !== deleted);
      const answer = await searchPage(2);
      expect(judged()).toEqual([]);
      expect(answer).not.toHaveProperty('partial');
      expect(isMarkedNotStorable(answer)).toBe(false);
      expect(servicesOf(answer)).toHaveLength(services);
      expect(answer.search.hits.hits).toHaveLength(
        healthy.search.hits.hits.length - gone,
      );
    },
  );

  describe('a publish gives every document a new id while a list is saved', () => {
    const publish = () => {
      docs = docs.map((doc) => ({ ...doc, id: `new-${doc.id}` }));
    };

    it.each<[string, number, Record<string, unknown>]>([
      ['page 1 with another limit', 1, { limit: 24 }],
      ['page 2', 2, {}],
      ['page 2 not grouped by service', 2, { group_by: 'location' }],
      ['page 1 with need tabs', 1, { ...needs, tabs: 'need', limit: 24 }],
      ['page 2 of a need tab', 2, { ...needs, need_tab: 'N-FOD' }],
    ])('%s shows its cards', async (_name, page, over) => {
      await searchPage(1, { ...over, limit: 25 });
      publish();
      const answer = await searchPage(page, over);
      expect(answer.search.hits.total.value).toBeGreaterThan(0);
      expect(servicesOf(answer).length).toBeGreaterThan(0);
      expect(answer).not.toHaveProperty('partial');

      stored.clear();
      const fresh = await searchPage(page, over);
      expect(withoutTime(answer)).toEqual(withoutTime(fresh));
    });

    it('the new list replaces the saved one', async () => {
      await searchPage(1);
      publish();
      await searchPage(2);
      await searchPage(3);
      expect(judged()).toEqual([]);
      expect(listWrites).toHaveLength(2);
    });

    it('only a saved tab is of the old index: the answer has no failed tab', async () => {
      const over = { ...needs, tabs: 'need' };
      await searchPage(1, over);
      const [mainList] = savedLists();
      publish();
      stored.delete(mainList);
      const answer = await searchPage(2, over);
      expect(answer).not.toHaveProperty('need_tabs_failed');
      const tab = answer.need_tabs.find((t: any) => t.key === 'N-FOD');
      expect(tab.ids.length).toBeGreaterThan(0);
    });

    it('the cards are gone again after the second decision: 503, nothing saved', async () => {
      await searchPage(1);
      stored.clear();
      cardsGone = true;
      await expect(searchPage(1)).rejects.toThrow(ServiceUnavailableException);
      expect(
        [...stored.keys()].filter((key) => /^(answer|list-order):/.test(key)),
      ).toEqual([]);
    });
  });

  it('a judge fails on page 1: nothing saved', async () => {
    down.add('hybrid_rrf_vector');
    await searchPage(1);
    expect(savedLists()).toEqual([]);
  });

  it('an emergency on page 1: nothing saved', async () => {
    classify.mockResolvedValue(classified(0.9));
    await searchPage(1);
    expect(savedLists()).toEqual([]);
  });

  it('an emergency on page 2 decides again', async () => {
    await searchPage(1);
    classify.mockResolvedValue(classified(0.9));
    await searchPage(2);
    expect(judged()).not.toEqual([]);
  });

  it('a tab fails on page 1: the main list is saved, no tab is', async () => {
    downAfterFirst.add('hybrid_rrf_need');
    const answer = await searchPage(1, { ...needs, tabs: 'need' });
    expect(answer.need_tabs_failed).toBe(true);
    expect(savedLists()).toHaveLength(1);
  });

  describe('the main list is saved, a tab is not', () => {
    const mainKey = () => savedLists()[0];
    const reverseSaved = () => {
      const entry = JSON.parse(stored.get(mainKey())!);
      const reversed = JSON.stringify({
        ...entry,
        services: entry.services.reverse(),
      });
      const key = mainKey();
      stored.clear();
      stored.set(key, reversed);
      return reversed;
    };

    it.each([{ tabs: 'need' }, { need_tab: 'N-FOD' }])(
      '%j on page 2 shows the saved main list, saves the tabs and leaves the main list alone',
      async (over) => {
        const fresh = await searchPage(2, { ...needs, ...over });
        stored.clear();
        await searchPage(1, needs);
        const main = await searchPage(2, needs);
        const kept = reverseSaved();
        const reversed = await searchPage(2, needs);
        const answer = await searchPage(2, { ...needs, ...over });
        const tabOf = (from: any) =>
          from.need_tabs.find((tab: any) => tab.key === 'N-FOD');
        expect(tabOf(answer).ids.length).toBeGreaterThan(0);
        expect(tabOf(answer)).toEqual(tabOf(fresh));
        expect(servicesOf(reversed)).not.toEqual(servicesOf(main));
        expect(servicesOf(answer)).toEqual(
          expect.arrayContaining(servicesOf(reversed)),
        );
        expect(stored.get(mainKey())).toBe(kept);
        expect(savedLists().length).toBeGreaterThan(1);

        await searchPage(2, { ...needs, ...over });
        expect(judged()).toEqual([]);
      },
    );

    it('the tab fails again: its own page is a 503, the main list still answers', async () => {
      await searchPage(1, needs);
      const main = servicesOf(await searchPage(2, needs));
      down.add('hybrid_rrf_vector');
      await expect(
        searchPage(2, { ...needs, need_tab: 'N-FOD' }),
      ).rejects.toThrow(ServiceUnavailableException);
      const answer = await searchPage(2, { ...needs, tabs: 'need' });
      expect(servicesOf(answer)).toEqual(main);
      expect(answer.need_tabs_failed).toBe(true);
      expect(answer).not.toHaveProperty('partial');
      expect(savedLists()).toHaveLength(1);
    });

    it('the classifier is down: no tab is decided from a failed read', async () => {
      await searchPage(1, needs);
      classify.mockResolvedValue(classifierDown);
      await expect(searchPage(2, { ...needs, tabs: 'need' })).rejects.toThrow(
        ServiceUnavailableException,
      );
      expect(savedLists()).toHaveLength(1);
    });
  });

  it('a saved list is not written again', async () => {
    await searchPage(1);
    await searchPage(2);
    await searchPage(3);
    expect(listWrites).toHaveLength(1);
  });

  it('a page from a saved list is not stored as a new answer', async () => {
    await searchPage(1);
    const afterPage1 = [...stored.keys()];
    await searchPage(2);
    expect([...stored.keys()]).toEqual(afterPage1);
  });

  it('a page with a saved tab list and no saved main list is not stored as a new answer', async () => {
    await searchPage(1, needs);
    const mainList = savedLists()[0];
    await searchPage(1, { ...needs, tabs: 'need' });
    stored.delete(mainList);
    const answers = () =>
      [...stored.keys()].filter((key) => !key.startsWith('list-order:'));
    const before = answers();
    await searchPage(2, { ...needs, tabs: 'need' });
    expect(answers()).toEqual(before);
  });

  it.each(['failed', 'unsure'] as const)(
    'the town lookup is %s on page 2: the pins and counts keep the town of the saved list',
    async (lookup) => {
      const over = {
        query: 'food shelf spokane',
        town: 'auto',
        coords,
        distance: 25,
        include_pins: 'true',
      };
      const pageTwo = async (onPageTwo: typeof townLookup) => {
        stored.clear();
        townLookup = 'ok';
        await searchPage(1, over);
        townLookup = onPageTwo;
        requests.length = 0;
        const answer = await searchPage(2, over);
        return { answer, sent: JSON.stringify(requests) };
      };
      const healthy = await pageTwo('ok');
      const failed = await pageTwo(lookup);
      expect(healthy.sent).toContain('indexed_shape');
      expect(failed.sent).toEqual(healthy.sent);
      expect(withoutTime(failed.answer)).toEqual(withoutTime(healthy.answer));
    },
  );

  it.each(['failed', 'unsure'] as const)(
    'the town lookup is %s for the map pins: they keep the town of the saved list',
    async (lookup) => {
      const over = { query: 'food shelf spokane', town: 'auto' };
      await searchPage(1, over);
      townLookup = lookup;
      const service = await build();
      await service.pins({ headers, query: pageQuery(1, over) });
      expect(searchPins.mock.lastCall![0].query.region).toEqual([spokane.id]);
    },
  );

  it('only the filter counts of the helper search fail: the new need tabs stay and are saved', async () => {
    await searchPage(1, needs);
    down.add('hybrid_facets');
    const answer = await searchPage(2, { ...needs, tabs: 'need' });
    expect(answer).not.toHaveProperty('need_tabs_failed');
    expect(answer.need_tabs.length).toBeGreaterThan(0);
    expect(savedLists().length).toBeGreaterThan(1);
  });

  it('the embedding fails: page 1 answers, a later page only from a saved list', async () => {
    embeddingDown = true;
    expect((await searchPage(1)).partial).toBe(true);
    await expect(searchPage(2)).rejects.toThrow(ServiceUnavailableException);
    embeddingDown = false;
    await searchPage(1);
    embeddingDown = true;
    expect(servicesOf(await searchPage(2))).toHaveLength(25);
  });

  it('the page 1 and page 2 calls of Norse end in one saved order', async () => {
    await searchPage(1, { limit: 100, include_pins: 'true' });
    await searchPage(2, { limit: 100 });
    expect(savedLists()).toHaveLength(1);
    expect(judged()).toEqual([]);
  });

  it('a failed request cache: every page is complete, in the same order', async () => {
    const healthy = await walk();
    stored.clear();
    redisDown = true;
    expect(await walk()).toEqual(healthy);
  });
});
