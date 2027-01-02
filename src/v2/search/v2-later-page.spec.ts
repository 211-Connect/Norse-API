import { TaxonomyService } from 'src/taxonomy/taxonomy.service';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { noteDegraded } from 'src/common/degraded/degraded-scope';
import { HeadersDto } from 'src/common/dto/headers.dto';
import {
  isMarkedNotStorable,
  markNotStorable,
} from 'src/common/interceptors/cdn-cache-control.interceptor';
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
const BEST = 130;
const PAGES = [1, 2, 3, 4, 5, 6];

const DOCS: FakeDoc[] = [
  ...Array.from({ length: BEST }, (_, i) =>
    [0, 1].map((copy) => ({
      id: `best${i}-${copy}`,
      service: `best${i}`,
      closeness: 0.8 - 0.0001 * i,
      word: i % 2 ? 3 : undefined,
      needs: { [NEED]: 0.95 },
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

describe('v2 search: a later page is true to its list, or fails openly', () => {
  const down = new Set<string>();
  const downAfterFirst = new Set<string>();
  const calls: string[] = [];
  const classify = jest.fn();
  const getSearchConfig = jest.fn();
  const getFacets = jest.fn();
  const write = jest.fn();
  let redisDown = false;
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
    redisDown = false;
    classify.mockReset().mockResolvedValue(classified());
    getSearchConfig.mockReset().mockResolvedValue({});
    getFacets
      .mockReset()
      .mockResolvedValue([{ facet: 'languages', name: 'Languages' }]);
    write.mockReset().mockResolvedValue(undefined);
  });

  const build = async () => {
    const index = new FakeHybridIndex(DOCS);
    const stored = new Map<string, unknown>();
    const tenantConfig = {
      getFacets,
      getSearchConfig,
    };
    const settings: Record<string, string> = {
      EMBEDDING_BASE_URL: 'https://embed.example',
      EMBEDDING_MODEL: 'model-x',
      RUNPOD_API_KEY: 'key',
      NEED_BOOST_ENABLED: 'true',
    };
    const config = { get: (key: string) => settings[key] };
    const module = await Test.createTestingModule({
      providers: [
        HybridSearchService,
        {
          provide: ElasticsearchService,
          useValue: {
            search: async (request: any) => {
              const answer = await index.search(request);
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
        {
          provide: RequestCacheService,
          useValue: {
            getOrSet: (_key: string, read: () => unknown) => read(),
            getMany: (keys: string[]) =>
              Promise.resolve(
                keys.map((key) => (redisDown ? undefined : stored.get(key))),
              ),
            setMany: (entries: Record<string, unknown>) => {
              if (!redisDown) {
                for (const entry of Object.entries(entries)) {
                  stored.set(...entry);
                }
              }
              return Promise.resolve();
            },
          },
        },
        { provide: MetricsService, useValue: metrics },
      ],
    }).compile();
    const hybrid = module.get(HybridSearchService);
    jest.spyOn(hybrid, 'embedQuery').mockResolvedValue([1]);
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
      begin: () => ({
        quick: Promise.resolve([]),
        places: Promise.resolve([]),
        outcome: Promise.resolve({ kind: 'none' }),
      }),
      tenantPlaces: () => Promise.resolve({ states: [], cityDocs: new Map() }),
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
      {} as RegionService,
      {} as RegionReachService,
      config as unknown as ConfigService,
      {
        read: () => Promise.resolve(undefined),
        write,
        readListOrder: () => Promise.resolve(undefined),
        writeListOrder: () => Promise.resolve(),
      } as unknown as V2AnswerCache,
      metrics,
      typedTown,
    );
  };

  const searchPage = async (
    page: number,
    over: Record<string, unknown> = {},
  ) => {
    const service = await build();
    return service.search({
      headers,
      query: Object.assign(new V2SearchQueryDto(), {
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
      }),
    });
  };

  const servicesOf = (answer: any): string[] =>
    answer.search.hits.hits
      .filter((hit: any) => !hit.folded)
      .map((hit: any) => hit._source.service_id);

  const walk = async () => {
    const seen: string[] = [];
    for (const page of PAGES) {
      const answer = await searchPage(page);
      expect(answer).not.toHaveProperty('partial');
      seen.push(...servicesOf(answer));
    }
    return seen;
  };

  const asksEmergency = (answer: any) =>
    answer.clarification.questions.some((q: any) => q.kind === 'emergency');

  it('the healthy walk misses no service and repeats none', async () => {
    const seen = await walk();
    expect(seen).toHaveLength(BEST);
    expect(new Set(seen).size).toBe(BEST);
  });

  it.each([2, 5])(
    'the meaning read times out on page %i: 503, not another list',
    async (page) => {
      down.add('hybrid_rrf_vector');
      await expect(searchPage(page)).rejects.toThrow(
        ServiceUnavailableException,
      );
    },
  );

  it.each([
    'hybrid_rrf_keyword',
    'hybrid_rrf_vector',
    'hybrid_rrf_taxonomy',
    'hybrid_rrf_need',
    'hybrid_document_facts',
    'hybrid_rrf_copies',
  ])('%s fails on page 2: 503', async (operation) => {
    down.add(operation);
    await expect(searchPage(2)).rejects.toThrow(ServiceUnavailableException);
  });

  it('the classifier fails on page 2: 503, not another order', async () => {
    classify.mockResolvedValue(classifierDown);
    await expect(searchPage(2)).rejects.toThrow(ServiceUnavailableException);
  });

  it('a judge fails on page 1: 200 with partial, not stored, and the next call is complete', async () => {
    down.add('hybrid_rrf_vector');
    const first = await searchPage(1);
    expect(servicesOf(first).length).toBeGreaterThan(0);
    expect(first).toHaveProperty('partial', true);
    expect(isMarkedNotStorable(first)).toBe(true);
    expect(write).not.toHaveBeenCalled();

    down.clear();
    const next = await searchPage(1);
    expect(next).not.toHaveProperty('partial');
    expect(write).toHaveBeenCalledTimes(1);
  });

  it.each([1, 2])(
    'a crisis text with a failed judge: page %i is 200 with the emergency question and partial',
    async (page) => {
      classify.mockResolvedValue(classified(0.9));
      down.add('hybrid_rrf_vector');
      const answer = await searchPage(page);
      expect(asksEmergency(answer)).toBe(true);
      expect(answer).toHaveProperty('partial', true);
    },
  );

  it.each([
    ['filter counts fail on page 2', 'hybrid_facets', 2, {}],
    ['need counts fail on page 2', 'hybrid_need_counts', 2, {}],
    [
      'map pins fail on page 1',
      'hybrid_response_pins',
      1,
      { include_pins: 'true' },
    ],
  ])('%s: 200, no partial, not stored', async (_n, operation, page, over) => {
    down.add(operation);
    const answer = await searchPage(page, over);
    expect(servicesOf(answer).length).toBeGreaterThan(0);
    expect(answer).not.toHaveProperty('partial');
    expect(isMarkedNotStorable(answer)).toBe(true);
    expect(write).not.toHaveBeenCalled();
  });

  it('the check for eligibility labels fails on page 2: the same list, not stored', async () => {
    classify.mockResolvedValue({
      ...classified(),
      eligibility: { status: 'ok', codes: [] },
    });
    const healthy = servicesOf(await searchPage(2));
    expect(calls).toContain('hybrid_eligibility_labelled_count');
    down.add('hybrid_eligibility_labelled_count');
    const answer = await searchPage(2);
    expect(servicesOf(answer)).toEqual(healthy);
    expect(isMarkedNotStorable(answer)).toBe(true);
  });

  it('the filter settings cannot be read on page 2: 200, not stored', async () => {
    getFacets.mockImplementation(async () => {
      noteDegraded();
      return [];
    });
    const answer = await searchPage(2);
    expect(answer).not.toHaveProperty('partial');
    expect(isMarkedNotStorable(answer)).toBe(true);
  });

  describe('need tabs', () => {
    const picks = { needs: ['N-FOD', 'N-HOU'] };

    it('only a tab fails: the main list is complete and the tab says so', async () => {
      const healthy = await searchPage(1, { ...picks, tabs: 'need' });
      calls.length = 0;
      downAfterFirst.add('hybrid_rrf_need');
      const answer = await searchPage(1, { ...picks, tabs: 'need' });
      expect(servicesOf(answer)).toEqual(servicesOf(healthy));
      expect(answer.need_tabs_failed).toBe(true);
      expect(answer).not.toHaveProperty('partial');
      expect(isMarkedNotStorable(answer)).toBe(true);
    });

    it('the main list fails too: partial', async () => {
      down.add('hybrid_rrf_need');
      expect(await searchPage(1, { ...picks, tabs: 'need' })).toHaveProperty(
        'partial',
        true,
      );
    });
  });

  it('a failed tenant config read: page 1 has partial, page 2 is 503', async () => {
    getSearchConfig.mockResolvedValue(markNotStorable({}));
    expect(await searchPage(1)).toHaveProperty('partial', true);
    await expect(searchPage(2)).rejects.toThrow(ServiceUnavailableException);
  });

  it('a failed request cache: every page is complete, in the same order', async () => {
    const healthy = await walk();
    redisDown = true;
    expect(await walk()).toEqual(healthy);
  });
});
