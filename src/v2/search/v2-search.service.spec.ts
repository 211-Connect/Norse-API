import { TaxonomyService } from 'src/taxonomy/taxonomy.service';
import { TIER1_CODES } from '../rules/sune';
/* eslint-disable @typescript-eslint/no-require-imports */
import { planUnder } from 'src/search/internal/ranking/fusion-plan';
import { isWeakMatch } from 'src/v2/rules/weak-match';
import { CRISIS_POOL } from './crisis-pool';
import { errors } from '@elastic/elasticsearch';
import { trace } from '@opentelemetry/api';
import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HeadersDto } from 'src/common/dto/headers.dto';
import { HybridSearchService } from 'src/search/hybrid-search.service';
import { SearchResponse } from 'src/search/dto/search-response.dto';
import { RULES_VERSION } from '../rules';
import {
  ClassifyResult,
  SearchClassificationClient,
} from './search-classification.client';
import { V2SearchQueryDto } from './dto/v2-search-query.dto';
import { UnderstandingService } from './understanding/understanding.service';
import { PAGE_NOT_READ_TEXT, V2SearchService } from './v2-search.service';
import { topTexts } from './questions-for';
import { tenantHotlines } from './tenant-settings';
import { hasContentWord } from './understanding/typed-text';
import { V2AnswerCache } from './v2-answer-cache';
import { modelText } from './model-text';
import { TypedTownService } from './typed-town/typed-town.service';
import { answerCacheKey } from './answer-cache-key';
import { RankTrace } from '../../search/internal/ranking/rank-trace';
import { noteDegraded } from 'src/common/degraded/degraded-scope';
import { MetricsService } from 'src/metrics/metrics.service';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { DEFAULT_HOTLINES, DEFAULT_TOP_AREAS } from '../rules/config';
import { TenantConfigService } from 'src/cms-config/tenant-config.service';
import { SearchConfigCache } from 'src/cms-config/types/search-config-cache';
import {
  RegionReachService,
  RegionService,
  RegionSummaryDto,
} from 'src/region/internal';
import {
  isMarkedNotStorable,
  markNotStorable,
} from 'src/common/interceptors/cdn-cache-control.interceptor';
import { questionKey } from 'src/common/testing/v2-rules-helpers';

const golden: {
  rows: {
    query: string;
    needs: Record<string, number>;
    emergency: { score: number; floor_hit: boolean };
  }[];
} = require('../rules/__fixtures__/golden-scores.json');

const headers = {
  'x-tenant-id': '11111111-1111-4111-8111-111111111111',
  'accept-language': 'en',
} as HeadersDto;

const hybridResponse = (total: number | { value: number } = 12) =>
  ({
    search: {
      took: 1,
      timed_out: false,
      _shards: {},
      // One unrelated hit: an empty page reads as match "spread".
      hits: {
        total,
        hits: [
          { _source: { name: 'a service', organization: { name: 'An Org' } } },
        ],
      },
    },
    facets: [],
  }) as unknown as SearchResponse;

const dto = (over: Partial<V2SearchQueryDto> = {}): V2SearchQueryDto =>
  Object.assign(new V2SearchQueryDto(), { clarify: 'auto' }, over);

const okResult = (
  scores: Record<string, number>,
  over: Partial<ClassifyResult> = {},
): ClassifyResult => ({
  signals: {
    needs: { status: 'ok', scores },
    emergency: { status: 'ok', score: 0.001, floor_hit: false },
  },
  scores,
  modelVersion: 'mv-1',
  eligibility: { status: 'unknown', cause: 'missing' },
  ...over,
});

const errorResult = (): ClassifyResult => ({
  signals: { needs: { status: 'error' }, emergency: { status: 'error' } },
  scores: {},
  modelVersion: null,
  eligibility: { status: 'unknown', cause: 'failed' },
});

const placesOf = (resolution: any) => {
  const found =
    resolution?.kind === 'offer' ? resolution.options : [resolution];
  return found
    .filter((place: any) => place?.region && place.matched_text)
    .map((place: any) => ({
      matched_text: place.matched_text,
      state: place.region.state,
      sure: resolution.kind === 'apply',
    }));
};

const quickOf = (resolution: any) =>
  placesOf(resolution)
    .slice(0, 1)
    .map((place: any) => ({ ...place, sure: true }));

function withBegin(town: { resolve: jest.Mock; begin?: jest.Mock }) {
  if (town.begin) return town;
  const begin = jest.fn((...args: unknown[]) => {
    const outcome = Promise.resolve(town.resolve(...args));
    return {
      outcome,
      quick: outcome.then(quickOf, () => []),
      places: outcome.then(placesOf, () => []),
    };
  });
  return { resolve: town.resolve, begin };
}

function build(opts: {
  classify?: jest.Mock;
  search?: jest.Mock;
  startEarlyRetrieval?: jest.Mock;
  townWordSignals?: jest.Mock;
  searchConfig?: SearchConfigCache;
  getSummaries?: jest.Mock;
  searchPins?: jest.Mock;
  cutoffWindow?: string;
  answerCache?: V2AnswerCache;
  metrics?: { recordEligibilitySignal: jest.Mock };
  typedTown?: {
    resolve: jest.Mock;
    begin?: jest.Mock;
    tenantPlaces?: jest.Mock;
  };
  namesOfCodes?: jest.Mock;
  spelling?: Record<string, string>;
  config?: Record<string, string>;
}) {
  const classify = opts.classify ?? jest.fn().mockResolvedValue(okResult({}));
  const searchHybrid =
    opts.search ?? jest.fn().mockResolvedValue(hybridResponse());
  const startEarlyRetrieval =
    opts.startEarlyRetrieval ?? jest.fn().mockReturnValue({ stage: undefined });
  const townWordSignals =
    opts.townWordSignals ?? jest.fn().mockResolvedValue({ wordDocs: null });
  const getSearchConfig = jest
    .fn()
    .mockResolvedValue(
      opts.searchConfig ??
        (opts.cutoffWindow ? { cutoff_window: opts.cutoffWindow } : {}),
    );
  const getSummaries = opts.getSummaries ?? jest.fn().mockResolvedValue([]);
  const createTabBatch = jest.fn();
  const searchPins =
    opts.searchPins ??
    jest.fn().mockResolvedValue({ total: 0, truncated: false, pins: [] });
  const typedTown = {
    tenantPlaces:
      opts.typedTown?.tenantPlaces ??
      jest.fn().mockResolvedValue({ states: [], cityDocs: new Map() }),
    ...withBegin(
      opts.typedTown ?? {
        resolve: jest.fn().mockResolvedValue({ kind: 'none' }),
      },
    ),
  };
  const namesOfCodes = opts.namesOfCodes ?? jest.fn().mockResolvedValue([]);
  const hybrid = {
    searchHybrid,
    searchPins,
    createTabBatch,
    startEarlyRetrieval,
    earlyTownSignals: jest.fn().mockResolvedValue({ wordDocs: null }),
    spellingOf: jest.fn().mockResolvedValue(opts.spelling ?? {}),
    townWordSignals,
  } as unknown as HybridSearchService;
  const service = new V2SearchService(
    new UnderstandingService(
      { classify } as unknown as SearchClassificationClient,
      hybrid,
      typedTown as unknown as TypedTownService,
      { namesOfCodes } as unknown as TaxonomyService,
    ),
    hybrid,
    { getSearchConfig } as unknown as TenantConfigService,
    { getSummaries } as unknown as RegionService,
    {
      reach: jest.fn(async () => ({ type: 'Polygon', coordinates: [] })),
      outline: jest.fn(async () => null),
      core: jest.fn(async () => null),
    } as unknown as RegionReachService,
    {
      get: (key: string) => opts.config?.[key],
    } as unknown as ConfigService,
    opts.answerCache ??
      ({
        readListOrder: jest.fn().mockResolvedValue(undefined),
        writeListOrder: jest.fn().mockResolvedValue(undefined),
        read: jest.fn().mockResolvedValue(undefined),
        write: jest.fn().mockResolvedValue(undefined),
      } as unknown as V2AnswerCache),
    (opts.metrics ?? {
      recordEligibilitySignal: jest.fn(),
    }) as unknown as MetricsService,
    typedTown as unknown as TypedTownService,
  );
  return {
    searchPins,
    service,
    classify,
    searchHybrid,
    createTabBatch,
    startEarlyRetrieval,
    townWordSignals,
    getSearchConfig,
    getSummaries,
    typedTown,
  };
}

describe('V2SearchService', () => {
  describe('filters, facets and counts (ISS-2499)', () => {
    it('passes filters, organization_id, age, geo_type, taxonomy, distance, sort, page and limit to searchHybrid unchanged', async () => {
      const { service, searchHybrid } = build({});
      const query = dto({
        query: 'food',
        filters: { languages: 'Spanish', age_group: ['a', 'b'] },
        organization_id: 'org-1',
        age: 30,
        geo_type: 'proximity',
        taxonomy: ['BH-1800'],
        distance: 10,
        sort: 'name',
        page: 2,
        limit: 50,
      });
      await service.search({ headers, query });
      const arg = searchHybrid.mock.calls[0][0];
      expect(arg.query).toMatchObject({
        filters: { languages: 'Spanish', age_group: ['a', 'b'] },
        organization_id: 'org-1',
        age: 30,
        geo_type: 'proximity',
        taxonomy: ['BH-1800'],
        distance: 10,
        sort: 'name',
        page: 2,
        limit: 50,
        query_type: 'hybrid',
      });
      expect(arg.query).not.toHaveProperty('needs');
      expect(arg.query).not.toHaveProperty('classify');
    });

    it('returns the facets from searchHybrid in the v2 response', async () => {
      const facets = [
        {
          key: 'languages',
          name: { en: 'Languages', locale: 'Languages' },
          values: [{ en: 'Spanish', locale: 'Spanish', doc_count: 7 }],
        },
      ];
      const { service } = build({
        search: jest.fn().mockResolvedValue({ ...hybridResponse(7), facets }),
      });
      const res = await service.search({
        headers,
        query: dto({ query: 'food', filters: { languages: 'Spanish' } }),
      });
      expect(res.facets).toEqual(facets);
    });

    it('sends needs to searchHybrid as selectedNeeds and countCodes together with the filters; needCounts do not leak into the response', async () => {
      const { service, searchHybrid } = build({
        search: jest.fn().mockResolvedValue({
          ...hybridResponse(7),
          needCounts: { 'N-FOD': 5 },
        }),
      });
      const res = await service.search({
        headers,
        query: dto({
          query: 'food',
          needs: ['N-FOD'],
          filters: { languages: 'Spanish' },
        }),
      });
      const arg = searchHybrid.mock.calls[0][0];
      expect(arg.selectedNeeds).toEqual(['N-FOD']);
      expect(arg.query.filters).toEqual({ languages: 'Spanish' });
      expect(res).not.toHaveProperty('needCounts');
    });

    it('clarify=never sends no countCodes, filters still pass', async () => {
      const { service, searchHybrid } = build({});
      await service.search({
        headers,
        query: dto({
          query: 'food',
          clarify: 'never',
          filters: { languages: 'Spanish' },
        }),
      });
      const arg = searchHybrid.mock.calls[0][0];
      expect(arg).not.toHaveProperty('countCodes');
      expect(arg.query.filters).toEqual({ languages: 'Spanish' });
    });

    describe('urgent count wiring', () => {
      const urgentFood = okResult(
        { 'N-FOD': 0.99, 'N-FOD-02': 1 },
        {
          signals: {
            needs: { status: 'ok', scores: { 'N-FOD': 0.99, 'N-FOD-02': 1 } },
            emergency: { status: 'ok', score: 0.001, floor_hit: false },
            urgency: { level: 'U-1', score: 0.97 },
          },
        },
      );
      const run = async (
        urgentCount: number | undefined,
        over: Partial<V2SearchQueryDto> = {},
      ) => {
        const { service, searchHybrid } = build({
          classify: jest.fn().mockResolvedValue(urgentFood),
          search: jest.fn().mockResolvedValue({
            ...hybridResponse(100),
            needCounts: { 'N-FOD-02': 5 },
            ...(urgentCount !== undefined && { urgentCount }),
          }),
        });
        const res = await service.search({
          headers,
          query: dto({ query: 'food bank today', ...over }),
        });
        const urgencyIds = res.clarification.questions
          .map(questionKey)
          .filter((id) => id.startsWith('urgency_'));
        return { res, arg: searchHybrid.mock.calls[0][0], urgencyIds };
      };

      it('asks for the urgent count and shows the question when the spread splits', async () => {
        const { res, arg, urgencyIds } = await run(20);
        expect(arg.countUrgent).toBe(true);
        expect(urgencyIds).toEqual(['urgency_confirm']);
        expect(res).not.toHaveProperty('urgentCount');
      });

      it('a missing urgent count (failed read) keeps the urgency question beside the results', async () => {
        const { res, urgencyIds } = await run(undefined);
        expect(urgencyIds).toEqual(['urgency_confirm']);
        expect(
          res.clarification.questions.find((q) => q.kind === 'urgency_confirm'),
        ).toMatchObject({ placement: 'with_results' });
      });

      it('clarify=never asks for no urgent count', async () => {
        const { arg } = await run(20, { clarify: 'never' });
        expect(arg).not.toHaveProperty('countUrgent');
      });
    });
  });

  it('starts the classify-independent retrieval before classify resolves', async () => {
    let resolveClassify!: (r: ClassifyResult) => void;
    const classify = jest.fn().mockReturnValue(
      new Promise<ClassifyResult>((r) => {
        resolveClassify = r;
      }),
    );
    const { service, startEarlyRetrieval, searchHybrid } = build({ classify });
    const pending = service.search({
      headers,
      query: dto({ query: 'food shelf', needs: ['N-01', 'N-X'] }),
    });
    // Classify starts after the tenant config read; a macrotask later every
    // microtask before it has run, however many spans wrap the steps.
    await new Promise((r) => setImmediate(r));
    expect(classify).toHaveBeenCalledTimes(1);
    expect(startEarlyRetrieval).toHaveBeenCalledTimes(1);
    expect(searchHybrid).not.toHaveBeenCalled();
    const early = startEarlyRetrieval.mock.calls[0][0];
    expect(early.query).toMatchObject({
      query: 'food shelf',
      query_type: 'hybrid',
    });
    expect(early.selectedNeeds).toEqual(['N-01']);
    expect(early).not.toHaveProperty('needScores');
    expect(early).not.toHaveProperty('countCodes');
    resolveClassify(okResult({}));
    await pending;
  });

  it('passes the early handle and the same inputs to searchHybrid', async () => {
    const handle = { stage: Promise.resolve() };
    const { service, startEarlyRetrieval, searchHybrid } = build({
      startEarlyRetrieval: jest.fn().mockReturnValue(handle),
    });
    await service.search({ headers, query: dto({ query: 'rent help' }) });
    const started = startEarlyRetrieval.mock.calls[0][0];
    const final = searchHybrid.mock.calls[0][0];
    expect(final.early).toBe(handle);
    expect(final.headers).toBe(started.headers);
    expect(final.query).toEqual(started.query);
    expect(final.body).toBe(started.body);
  });

  describe('relevance_cutoff default follows the tenant cutoff_window setting', () => {
    const cutoffOf = async (
      query: Partial<V2SearchQueryDto>,
      cutoffWindow?: string,
    ) => {
      const { service, searchHybrid } = build({ cutoffWindow });
      await service.search({ headers, query: dto(query) });
      return searchHybrid.mock.calls[0][0].query.relevance_cutoff;
    };
    const on = 'on';
    const off = 'off';
    it('tenant unset, absent: on (default)', async () => {
      expect(await cutoffOf({ query: 'rent help' })).toBe('on');
    });
    it('tenant off, absent: off (tenant switch)', async () => {
      expect(await cutoffOf({ query: 'rent help' }, off)).toBe('off');
    });
    it('tenant off, caller on: on', async () => {
      expect(
        await cutoffOf({ query: 'rent help', relevance_cutoff: 'on' }, off),
      ).toBe('on');
    });
    it('tenant unset, caller off: off', async () => {
      expect(
        await cutoffOf({ query: 'rent help', relevance_cutoff: 'off' }),
      ).toBe('off');
    });
    it('tenant value null or unknown, absent: on', async () => {
      const { service, searchHybrid } = build({
        searchConfig: { cutoff_window: null },
      });
      await service.search({ headers, query: dto({ query: 'rent help' }) });
      expect(searchHybrid.mock.calls[0][0].query.relevance_cutoff).toBe('on');
      const other = build({
        searchConfig: { cutoff_window: 'maybe' as never },
      });
      await other.service.search({
        headers,
        query: dto({ query: 'rent help' }),
      });
      expect(other.searchHybrid.mock.calls[0][0].query.relevance_cutoff).toBe(
        'on',
      );
    });
    it('failed tenant config read: default on, and the answer is not stored', async () => {
      const write = jest.fn().mockResolvedValue(undefined);
      const { service, searchHybrid } = build({
        searchConfig: markNotStorable({}),
        answerCache: {
          readListOrder: jest.fn().mockResolvedValue(undefined),
          writeListOrder: jest.fn().mockResolvedValue(undefined),
          read: jest.fn().mockResolvedValue(undefined),
          write,
        } as unknown as V2AnswerCache,
      });
      await service.search({ headers, query: dto({ query: 'rent help' }) });
      expect(searchHybrid.mock.calls[0][0].query.relevance_cutoff).toBe('on');
      expect(write).not.toHaveBeenCalled();
    });
    it('tenant on, absent: on', async () => {
      expect(await cutoffOf({ query: 'rent help' }, on)).toBe('on');
    });
    it('tenant on, caller off: off', async () => {
      expect(
        await cutoffOf({ query: 'rent help', relevance_cutoff: 'off' }, on),
      ).toBe('off');
    });
    const pinsCutoff = async (
      query: Partial<V2SearchQueryDto>,
      cutoffWindow?: string,
    ) => {
      const searchPins = jest
        .fn()
        .mockResolvedValue({ total: 0, truncated: false, pins: [] });
      const { service } = build({ cutoffWindow, searchPins });
      await service.pins({ headers, query: dto(query) });
      return searchPins.mock.calls[0][0].query.relevance_cutoff;
    };
    it('pins match the list: tenant on, absent: on', async () => {
      expect(await pinsCutoff({ query: 'rent help' }, on)).toBe('on');
    });
    it('pins: tenant unset, absent: on', async () => {
      expect(await pinsCutoff({ query: 'rent help' })).toBe('on');
    });
    it('pins: tenant off, absent: off', async () => {
      expect(await pinsCutoff({ query: 'rent help' }, off)).toBe('off');
    });
    it('pins: tenant on, empty query: off', async () => {
      expect(await pinsCutoff({ query: '' }, on)).toBe('off');
    });
    it('tenant on, empty query (browse): off', async () => {
      expect(await cutoffOf({ query: '' }, on)).toBe('off');
      expect(await cutoffOf({ query: '   ' }, on)).toBe('off');
    });
  });

  it.each(['distance', 'name', 'organization'] as const)(
    'sends sort=%s and coords to the hybrid query',
    async (sort) => {
      const { service, searchHybrid } = build({});
      await service.search({
        headers,
        query: dto({ query: 'rent help', sort, coords: [-122.3, 47.6] }),
      });
      const q = searchHybrid.mock.calls[0][0].query;
      expect(q.sort).toBe(sort);
      expect(q.coords).toEqual([-122.3, 47.6]);
    },
  );

  // David 2026-11-18: sort is required at the API level. v2 passes the v1
  // sort parameter to the hybrid query unchanged.
  it.each(['relevance', 'distance', 'name', 'organization'] as const)(
    'passes sort=%s to searchHybrid',
    async (sort) => {
      const { service, searchHybrid } = build({});
      await service.search({ headers, query: dto({ query: 'food', sort }) });
      expect(searchHybrid.mock.calls[0][0].query.sort).toBe(sort);
    },
  );

  it('starts no early retrieval when there is no text', async () => {
    const { service, startEarlyRetrieval, searchHybrid } = build({});
    await service.search({ headers, query: dto({ query: '' }) });
    expect(startEarlyRetrieval).not.toHaveBeenCalled();
    expect(searchHybrid.mock.calls[0][0]).not.toHaveProperty('early');
  });

  // Break run 2026-11-14: accept-language xx-YY was a 500, because the index
  // hybrid_search_resources_xx does not exist.
  it('turns a missing language index into a 400 that names the language', async () => {
    const notFound = Object.assign(new Error('index_not_found_exception'), {
      meta: {
        statusCode: 404,
        body: { error: { type: 'index_not_found_exception' } },
      },
    });
    const { service } = build({
      search: jest.fn().mockRejectedValue(notFound),
    });
    const err = await service
      .search({
        headers: { ...headers, 'accept-language': 'xx-YY' } as HeadersDto,
        query: dto({ query: 'food' }),
      })
      .catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getStatus()).toBe(400);
    expect(JSON.stringify(err.getResponse())).toContain(
      'no search index for accept-language xx-YY',
    );
  });

  // Break run 2026-11-14: 500 emoji (1000 UTF-16 units, under the cap) made
  // Elasticsearch fail with "input automaton is too large", a 500.
  it.each([
    'failed to create query: input automaton is too large: 1001',
    'failed to create query: The length of prefix [1200] used in the Prefix Query request has exceeded the allowed maximum of [1000].',
  ])('turns a query-too-large search error into a 400', async (reason) => {
    const tooLarge = Object.assign(
      new Error('search_phase_execution_exception'),
      {
        meta: {
          statusCode: 400,
          body: {
            error: {
              type: 'search_phase_execution_exception',
              root_cause: [{ type: 'query_shard_exception', reason }],
            },
          },
        },
      },
    );
    const { service } = build({
      search: jest.fn().mockRejectedValue(tooLarge),
    });
    const err = await service
      .search({ headers, query: dto({ query: '😀'.repeat(500) }) })
      .catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(JSON.stringify(err.getResponse())).toContain(
      'query is too long for search',
    );
  });

  // The real client error: a ResponseError built from the HTTP body, as
  // @elastic/transport reports it (meta.body.error.type / root_cause).
  const responseError = (statusCode: number, error: Record<string, unknown>) =>
    new errors.ResponseError({
      body: { error, status: statusCode },
      statusCode,
      headers: {},
      warnings: null,
      meta: {} as any,
    });

  it('turns a real ResponseError index_not_found_exception into a 400', async () => {
    const real = responseError(404, {
      root_cause: [
        {
          type: 'index_not_found_exception',
          reason: 'no such index [hybrid_search_resources_xx]',
          'resource.type': 'index_or_alias',
          'resource.id': 'hybrid_search_resources_xx',
          index: 'hybrid_search_resources_xx',
        },
      ],
      type: 'index_not_found_exception',
      reason: 'no such index [hybrid_search_resources_xx]',
    });
    const { service } = build({ search: jest.fn().mockRejectedValue(real) });
    const err = await service
      .search({ headers, query: dto({ query: 'food' }) })
      .catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(JSON.stringify(err.getResponse())).toContain('no search index');
  });

  it.each([
    [
      'automaton, by type',
      {
        type: 'search_phase_execution_exception',
        reason: 'all shards failed',
        root_cause: [
          {
            type: 'too_complex_to_determinize_exception',
            reason:
              'Determinizing automaton would require more than 10000 work',
          },
        ],
      },
    ],
    [
      'automaton, by text',
      {
        type: 'search_phase_execution_exception',
        reason: 'all shards failed',
        root_cause: [
          {
            type: 'query_shard_exception',
            reason:
              'failed to create query: input automaton is too large: 1001',
          },
        ],
      },
    ],
    [
      'prefix length, by text',
      {
        type: 'search_phase_execution_exception',
        reason: 'all shards failed',
        root_cause: [
          {
            type: 'query_shard_exception',
            reason:
              'failed to create query: The length of prefix [1200] used in the Prefix Query request has exceeded the allowed maximum of [1000].',
          },
        ],
      },
    ],
  ])('turns a real ResponseError (%s) into a 400', async (_label, error) => {
    const real = responseError(400, error);
    const { service } = build({ search: jest.fn().mockRejectedValue(real) });
    const err = await service
      .search({ headers, query: dto({ query: 'food' }) })
      .catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(JSON.stringify(err.getResponse())).toContain(
      'query is too long for search',
    );
  });

  it('does not treat an unrelated real ResponseError as too large', async () => {
    const real = responseError(400, {
      type: 'search_phase_execution_exception',
      reason: 'all shards failed',
      root_cause: [{ type: 'parse_exception', reason: 'bad' }],
    });
    const { service } = build({ search: jest.fn().mockRejectedValue(real) });
    await expect(
      service.search({ headers, query: dto({ query: 'food' }) }),
    ).rejects.toBe(real);
  });

  it('rethrows other search errors unchanged', async () => {
    const boom = new Error('boom');
    const { service } = build({ search: jest.fn().mockRejectedValue(boom) });
    await expect(
      service.search({ headers, query: dto({ query: 'food' }) }),
    ).rejects.toBe(boom);
  });

  it('skips classify when there is no text and still searches', async () => {
    const { service, classify, searchHybrid } = build({});
    const res = await service.search({ headers, query: dto({ query: '   ' }) });
    expect(classify).not.toHaveBeenCalled();
    expect(searchHybrid).toHaveBeenCalledTimes(1);
    expect(res.model_version).toBeNull();
    expect(res.intent.query).toBeNull();
    expect(res.rules_version).toBe(RULES_VERSION);
    expect(res).not.toHaveProperty('emergency');
  });

  it('sends one normalized text form to the models and keeps the typed text elsewhere', async () => {
    const { service, classify, startEarlyRetrieval, searchHybrid } = build({});
    const res = await service.search({
      headers,
      query: dto({ query: 'FOOD PANTRY?' }),
    });
    // The early stage embeds options.query.query.
    expect(startEarlyRetrieval.mock.calls[0][0].query.query).toBe(
      'food pantry',
    );
    expect(classify.mock.calls[0][0]).toBe('food pantry');
    expect(searchHybrid.mock.calls[0][0].query.query).toBe('food pantry');
    expect(res.intent.query).toBe('FOOD PANTRY?');
  });

  it('sends exactly 512 characters to classify for a 600-character query and searches with the full query', async () => {
    const { service, classify, searchHybrid } = build({});
    const long = 'a'.repeat(600);
    await service.search({ headers, query: dto({ query: long }) });
    expect(classify).toHaveBeenCalledTimes(1);
    expect(classify.mock.calls[0][0]).toHaveLength(512);
    expect(classify.mock.calls[0][0]).toBe(long.slice(0, 512));
    expect(searchHybrid.mock.calls[0][0].query.query).toBe(long);
  });

  // A cut inside a surrogate pair would send ml-broker half an emoji, which
  // can fail the call and lose the emergency band (David, PR #279 review).
  describe('the 512 cut never splits a character', () => {
    const loneSurrogate =
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    const sent = async (query: string) => {
      const { service, classify } = build({});
      await service.search({ headers, query: dto({ query }) });
      return classify.mock.calls[0][0] as string;
    };

    it('drops a pair that would straddle the cut', async () => {
      const text = await sent('a'.repeat(511) + '😀' + 'tail');
      expect(text).toBe('a'.repeat(511));
      expect(text).not.toMatch(loneSurrogate);
    });

    it('keeps a pair that ends exactly at the cut', async () => {
      const text = await sent('a'.repeat(510) + '😀' + 'tail');
      expect(text).toBe('a'.repeat(510) + '😀');
      expect(text).toHaveLength(512);
    });

    it('never sends a lone surrogate for an all-emoji query', async () => {
      expect(await sent('😀'.repeat(300))).not.toMatch(loneSurrogate);
    });
  });

  it('leaves a 512-character query unchanged', async () => {
    const { service, classify } = build({});
    const text = 'b'.repeat(512);
    await service.search({ headers, query: dto({ query: text }) });
    expect(classify.mock.calls[0][0]).toBe(text);
  });

  it('does not classify a whitespace-only query', async () => {
    const { service, classify } = build({});
    await service.search({ headers, query: dto({ query: '   \n\t ' }) });
    expect(classify).not.toHaveBeenCalled();
  });

  it('classifies a string query with the tenant id and reports the model version', async () => {
    const { service, classify } = build({
      classify: jest.fn().mockResolvedValue(okResult({ 'N-HOU-02': 0.99 })),
    });
    const res = await service.search({
      headers,
      query: dto({ query: ' rent help ' }),
    });
    expect(classify).toHaveBeenCalledWith(
      'rent help',
      headers['x-tenant-id'],
      'on',
    );
    expect(res.model_version).toBe('mv-1');
    expect(res.intent.query).toBe(' rent help ');
  });

  it('returns results with model_version null when classify fails', async () => {
    const { service, searchHybrid } = build({
      classify: jest.fn().mockResolvedValue(errorResult()),
    });
    const res = await service.search({
      headers,
      query: dto({ query: 'rent' }),
    });
    expect(res.search.hits.total).toEqual(12);
    expect(res.model_version).toBeNull();
    // Band unknown has no field (Decision 54): no emergency question, no block.
    expect(res).not.toHaveProperty('emergency');
    expect(
      res.clarification.questions.find((q) => q.kind === 'emergency'),
    ).toBeUndefined();
    expect(searchHybrid).toHaveBeenCalledTimes(1);
  });

  it('maps boostNeeds to NeedScore with tier and classify score', async () => {
    const { service, searchHybrid } = build({
      classify: jest
        .fn()
        .mockResolvedValue(okResult({ 'N-HOU-02': 0.99, 'N-HOU': 0.95 })),
    });
    await service.search({ headers, query: dto({ query: 'rent' }) });
    const arg = searchHybrid.mock.calls[0][0];
    expect(arg.needScores).toEqual([
      { code: 'N-HOU-02', tier: 'tier2', score: 0.99 },
    ]);
  });

  it('gives a caller need score 1 and its tier, and skips N-X', async () => {
    const { service, searchHybrid } = build({});
    await service.search({
      headers,
      query: dto({ query: '', needs: ['N-HOU', 'N-FOD-01', 'N-X'] }),
    });
    const arg = searchHybrid.mock.calls[0][0];
    expect(arg.needScores).toEqual(
      expect.arrayContaining([
        { code: 'N-HOU', tier: 'tier1', score: 1, picked: true },
        { code: 'N-FOD-01', tier: 'tier2', score: 1, picked: true },
      ]),
    );
    expect(arg.needScores.map((n: { code: string }) => n.code)).not.toContain(
      'N-X',
    );
  });

  it('runs the hybrid search and keeps v2-only fields out of the v1 query', async () => {
    const { service, searchHybrid } = build({});
    await service.search({
      headers,
      query: dto({
        query: 'rent',
        needs: ['N-HOU'],
        not_needed: ['N-FOD'],
        urgency: 'U-2',
        clarify: 'never',
        page: 2,
        limit: 50,
      }),
    });
    const arg = searchHybrid.mock.calls[0][0];
    expect(arg.headers).toBe(headers);
    expect(arg.query.query_type).toBe('hybrid');
    expect(arg.query.page).toBe(2);
    expect(arg.query.limit).toBe(50);
    for (const key of [
      'needs',
      'passed_needs',
      'not_needed',
      'unanswered',
      'crisis',
      'urgency',
      'questions',
    ]) {
      expect(arg.query).not.toHaveProperty(key);
    }
  });

  it('passes a body through to searchHybrid', async () => {
    const { service, searchHybrid } = build({});
    const body = { geometry: { type: 'Point', coordinates: [1, 2] } };
    await service.search({
      headers,
      query: dto({ query: 'rent' }),
      body: body as never,
    });
    expect(searchHybrid.mock.calls[0][0].body).toBe(body);
  });

  it('leaves body absent when none is given', async () => {
    const { service, searchHybrid } = build({});
    await service.search({ headers, query: dto({ query: 'rent' }) });
    expect(searchHybrid.mock.calls[0][0].body).toBeUndefined();
  });

  it('builds intent from the decision: caller and inferred needs, urgency', async () => {
    const { service } = build({
      classify: jest.fn().mockResolvedValue(okResult({ 'N-HOU-02': 0.99 })),
    });
    const res = await service.search({
      headers,
      query: dto({ query: 'rent', needs: ['N-FOD-01'], urgency: 'U-3' }),
    });
    expect(res.intent.needs).toEqual(
      expect.arrayContaining([
        {
          value: 'N-FOD-01',
          source: 'caller',
          state: 'use',
          description: expect.stringMatching(/\S/),
          urgency: {
            value: 'U-3',
            source: 'caller',
            state: expect.any(String),
          },
        },
        expect.objectContaining({
          value: 'N-HOU-02',
          urgency: {
            value: 'U-3',
            source: 'caller',
            state: expect.any(String),
          },
          source: 'inferred',
          state: 'use',
          confidence: 0.99,
          description: expect.stringMatching(/\S/),
        }),
      ]),
    );
    expect(res.intent.urgency).toEqual({
      value: 'U-3',
      source: 'caller',
      state: expect.any(String),
    });
    for (const need of res.intent.needs) {
      expect(need.urgency).toEqual(res.intent.urgency);
      expect(need.urgency).not.toBe(res.intent.urgency);
    }
  });

  it('reads the hits total as a number or as { value }', async () => {
    // total 0 drops every needs question, so only the total changes the output.
    const scores = { 'N-HOU-02': 0.5, 'N-HOU-03': 0.4 };
    const asNumber = build({
      classify: jest.fn().mockResolvedValue(okResult(scores)),
      search: jest.fn().mockResolvedValue(hybridResponse(0)),
    });
    const asObject = build({
      classify: jest.fn().mockResolvedValue(okResult(scores)),
      search: jest.fn().mockResolvedValue(hybridResponse({ value: 0 })),
    });
    const a = await asNumber.service.search({
      headers,
      query: dto({ query: 'x' }),
    });
    const b = await asObject.service.search({
      headers,
      query: dto({ query: 'x' }),
    });
    expect(a.clarification).toEqual(b.clarification);
    expect(a.clarification.questions.filter((q) => q.type === 'need')).toEqual(
      [],
    );
  });

  it('an unreadable hits.total is not counted (totalCounted false from the hybrid service), keeps needs questions and leaks no totalCounted', async () => {
    const scores = { 'N-HOU-02': 0.5, 'N-HOU-03': 0.4 };
    {
      const unreadable = build({
        classify: jest.fn().mockResolvedValue(okResult(scores)),
        search: jest.fn().mockResolvedValue({
          ...hybridResponse(0),
          totalCounted: false,
        } as never),
      });
      const zero = build({
        classify: jest.fn().mockResolvedValue(okResult(scores)),
        search: jest.fn().mockResolvedValue(hybridResponse(0)),
      });
      const a = await unreadable.service.search({
        headers,
        query: dto({ query: 'x' }),
      });
      const b = await zero.service.search({
        headers,
        query: dto({ query: 'x' }),
      });
      const needsQ = (r: typeof a) =>
        r.clarification.questions.filter((q) => q.type === 'need');
      expect(needsQ(b)).toEqual([]);
      expect(needsQ(a).length).toBeGreaterThan(0);
      expect('totalCounted' in a).toBe(false);
    }
  });

  it('compares need counts with the service total when hits.total counts folded entries, and leaks no serviceTotal', async () => {
    const scores = { 'N-HOU-02': 0.5, 'N-HOU-03': 0.4 };
    const run = async (extra: Record<string, unknown>) => {
      const t = build({
        classify: jest.fn().mockResolvedValue(okResult(scores)),
        search: jest.fn().mockImplementation(async (arg: any) => ({
          ...hybridResponse(40),
          needCounts: Object.fromEntries(
            (arg.countCodes as string[]).map((c) => [c, 10]),
          ),
          ...extra,
        })),
      });
      return t.service.search({ headers, query: dto({ query: 'x' }) });
    };
    const needsQ = (r: Awaited<ReturnType<typeof run>>) =>
      r.clarification.questions.filter((q) => q.type === 'need');
    const entries = await run({});
    const services = await run({ serviceTotal: 10 });
    expect(needsQ(entries).length).toBeGreaterThan(0);
    expect(needsQ(services)).toEqual([]);
    expect('serviceTotal' in services).toBe(false);
  });

  it('feeds a golden row through the service: at most 3 questions, snake_case keys', async () => {
    let sawQuestionWithOptions = false;
    for (const r of golden.rows) {
      const { service: s } = build({
        classify: jest.fn().mockResolvedValue(
          okResult(r.needs, {
            signals: {
              needs: { status: 'ok', scores: r.needs },
              emergency: {
                status: 'ok',
                score: r.emergency.score,
                floor_hit: r.emergency.floor_hit,
              },
            },
          }),
        ),
      });
      const res = await s.search({ headers, query: dto({ query: r.query }) });
      expect(res.clarification.rules_version).toBe(RULES_VERSION);
      expect(res.clarification.questions.length).toBeLessThanOrEqual(3);
      const json = JSON.stringify(res.clarification.questions);
      expect(json).not.toMatch(
        /"(multiSelect|allowOther|noneOfThese|resultsCount)"/,
      );
      for (const q of res.clarification.questions) {
        expect(q).toHaveProperty('multi_select');
        expect(q).toHaveProperty('allow_other');
        expect(q).toHaveProperty('none_of_these');
        if (q.options.length > 0) sawQuestionWithOptions = true;
      }
    }
    expect(sawQuestionWithOptions).toBe(true);
  });

  describe('need blocks and counts (ISS-2499)', () => {
    it('sends caller needs as selectedNeeds, without N-X', async () => {
      const { service, searchHybrid } = build({});
      await service.search({
        headers,
        query: dto({ needs: ['N-FOD-01', 'N-X', 'N-HOU'] }),
      });
      expect(searchHybrid.mock.calls[0][0].selectedNeeds).toEqual([
        'N-FOD-01',
        'N-HOU',
        'N-FOD',
      ]);
    });

    it('a picked Tier 2 need adds its Tier 1 parent as a pick: selectedNeeds and boost', async () => {
      const { service, searchHybrid } = build({});
      await service.search({
        headers,
        query: dto({ needs: ['N-HOU-04', 'N-FOD-01'] }),
      });
      const call = searchHybrid.mock.calls[0][0];
      expect(call.selectedNeeds).toEqual([
        'N-HOU-04',
        'N-FOD-01',
        'N-HOU',
        'N-FOD',
      ]);
      expect(call.needScores).toEqual(
        expect.arrayContaining([
          { code: 'N-HOU', tier: 'tier1', score: 1, picked: true },
          { code: 'N-FOD', tier: 'tier1', score: 1, picked: true },
        ]),
      );
    });

    it('a URL that already holds the parents gives the same picks', async () => {
      const a = build({});
      await a.service.search({
        headers,
        query: dto({ needs: ['N-HOU-04', 'N-HOU'] }),
      });
      const b = build({});
      await b.service.search({ headers, query: dto({ needs: ['N-HOU-04'] }) });
      const ca = a.searchHybrid.mock.calls[0][0];
      const cb = b.searchHybrid.mock.calls[0][0];
      expect([...ca.selectedNeeds].sort()).toEqual(
        [...cb.selectedNeeds].sort(),
      );
      const byCode = (x: { code: string }, y: { code: string }) =>
        x.code.localeCompare(y.code);
      expect([...ca.needScores].sort(byCode)).toEqual(
        [...cb.needScores].sort(byCode),
      );
    });

    it('a guessed child does not add its guessed parent', async () => {
      const { service, searchHybrid } = build({
        classify: jest
          .fn()
          .mockResolvedValue(okResult({ 'N-HOU-04': 0.99, 'N-HOU': 0.9 })),
      });
      await service.search({ headers, query: dto({ query: 'rent help' }) });
      const call = searchHybrid.mock.calls[0][0];
      expect(call.selectedNeeds).toBeUndefined();
      expect(
        call.needScores.map((n: { code: string }) => n.code),
      ).not.toContain('N-HOU');
    });

    it('sends no selectedNeeds when N-X is the only need', async () => {
      const { service, searchHybrid } = build({});
      await service.search({ headers, query: dto({ needs: ['N-X'] }) });
      expect(searchHybrid.mock.calls[0][0].selectedNeeds).toBeUndefined();
    });

    it('a model guess never makes a block, at any confidence', async () => {
      const { service, searchHybrid } = build({
        classify: jest.fn().mockResolvedValue(okResult({ 'N-FOD-01': 0.999 })),
      });
      await service.search({ headers, query: dto({ query: 'food' }) });
      expect(searchHybrid.mock.calls[0][0].selectedNeeds).toBeUndefined();
    });

    it('not_needed and unanswered never make a block', async () => {
      const { service, searchHybrid } = build({});
      await service.search({
        headers,
        query: dto({ not_needed: ['N-FOD'], unanswered: ['N-HOU'] }),
      });
      expect(searchHybrid.mock.calls[0][0].selectedNeeds).toBeUndefined();
    });

    it('not_needed never makes a block', async () => {
      const { service, searchHybrid } = build({});
      await service.search({
        headers,
        query: dto({ not_needed: ['N-FOD'] }),
      });
      expect(searchHybrid.mock.calls[0][0].selectedNeeds).toBeUndefined();
    });

    it('asks for the rules engine count_codes and passes the counts through', async () => {
      const search = jest.fn().mockResolvedValue({
        ...hybridResponse(),
        needCounts: { 'N-FOD': 3 },
      });
      const { service } = build({
        classify: jest
          .fn()
          .mockResolvedValue(okResult({ 'N-FOD-01': 0.9, 'N-HOU-01': 0.8 })),
        search,
      });
      const res: any = await service.search({
        headers,
        query: dto({ query: 'food' }),
      });
      const arg = search.mock.calls[0][0];
      expect(Array.isArray(arg.countCodes)).toBe(true);
      expect(arg.countCodes).not.toContain('N-X');
      expect('needCounts' in res).toBe(false); // internal field is not in the response
    });

    it('clarify=never does not count', async () => {
      const { service, searchHybrid } = build({
        classify: jest.fn().mockResolvedValue(okResult({ 'N-FOD-01': 0.9 })),
      });
      await service.search({
        headers,
        query: dto({ query: 'food', clarify: 'never' }),
      });
      expect(searchHybrid.mock.calls[0][0].countCodes).toBeUndefined();
    });

    it('not counted (no needCounts) keeps by_code null: every option stays', async () => {
      const { service } = build({
        classify: jest.fn().mockResolvedValue(okResult({ 'N-FOD-01': 0.9 })),
      });
      const res: any = await service.search({
        headers,
        query: dto({ query: 'food' }),
      });
      // no needCounts from the search: options keep, none drops to 0
      expect(res.clarification).toBeDefined();
    });

    it('counted: a requested code with no count is written as 0 and its option stays with 0', async () => {
      const search = jest.fn().mockImplementation(async (a: any) => ({
        ...hybridResponse(10),
        needCounts: Object.fromEntries(
          (a.countCodes as string[]).map((c) => [c, 0]),
        ),
      }));
      const { service } = build({
        classify: jest
          .fn()
          .mockResolvedValue(okResult({ 'N-FOD': 0.9, 'N-FOD-01': 0.5 })),
        search,
      });
      const res: any = await service.search({
        headers,
        query: dto({ query: 'food' }),
      });
      const needQs = res.clarification.questions.filter(
        (q: any) => q.type === 'need',
      );
      // Tier 1 at 0.9 makes the area clear; the hits hold no query word, so a
      // Tier 2 at 0.5 settles no kind (D1, rule R3): the area question stays,
      // each option with its count of 0.
      expect(needQs.map(questionKey)).toEqual(['area:N-FOD']);
      expect(needQs[0].options.every((o: any) => o.results_count === 0)).toBe(
        true,
      );
    });
  });

  describe('emergency in the response (ADR 0039 Decisions 50, 51, 54, 55)', () => {
    const withEmergency = (score: number) =>
      okResult(
        {},
        {
          signals: {
            needs: { status: 'ok', scores: {} },
            emergency: { status: 'ok', score, floor_hit: false },
          },
        },
      );
    const emergencyQ = (res: { clarification: { questions: any[] } }) =>
      res.clarification.questions.find((q) => q.kind === 'emergency');

    // Decision 28: only band none with no emergency question may be stored by a
    // shared cache. The mark is invisible to the JSON body (Decision 59).
    describe('shared-cache rule (Decision 28)', () => {
      const run = async (classify: jest.Mock, over = {}) => {
        const { service } = build({ classify });
        return service.search({
          headers,
          query: dto({ query: 'help', ...over }),
        });
      };

      it('a clean band-none answer is storable', async () => {
        const res = await run(jest.fn().mockResolvedValue(okResult({})));
        expect(isMarkedNotStorable(res)).toBe(false);
      });

      it('a popup-band answer is not storable', async () => {
        const res = await run(jest.fn().mockResolvedValue(withEmergency(0.9)));
        expect(emergencyQ(res)).toBeDefined();
        expect(isMarkedNotStorable(res)).toBe(true);
      });

      it('a soft-band answer is not storable', async () => {
        const res = await run(jest.fn().mockResolvedValue(withEmergency(0.3)));
        expect(emergencyQ(res)).toBeDefined();
        expect(isMarkedNotStorable(res)).toBe(true);
      });

      it('a failed emergency check is not storable', async () => {
        const res = await run(jest.fn().mockResolvedValue(errorResult()));
        expect(isMarkedNotStorable(res)).toBe(true);
      });

      it('a caller U-0 answer is not storable', async () => {
        const res = await run(jest.fn().mockResolvedValue(okResult({})), {
          urgency: 'U-0',
        });
        expect(emergencyQ(res)).toBeDefined();
        expect(isMarkedNotStorable(res)).toBe(true);
      });

      it('the mark adds no key to the response', async () => {
        const res = await run(jest.fn().mockResolvedValue(withEmergency(0.9)));
        expect(Object.keys(JSON.parse(JSON.stringify(res))).sort()).toEqual(
          Object.keys(res).sort(),
        );
      });
    });

    it('top-level keys hold no emergency block', async () => {
      const { service } = build({
        classify: jest.fn().mockResolvedValue(withEmergency(0.9)),
      });
      const res = await service.search({
        headers,
        query: dto({ query: 'help' }),
      });
      expect(Object.keys(res).sort()).toEqual([
        'clarification',
        'facets',
        'grouped_by',
        'intent',
        'location_used',
        'model_version',
        'rules_version',
        'search',
        'weak_match',
      ]);
    });
    it('popup band -> emergency question, urgency options only', async () => {
      const { service } = build({
        classify: jest.fn().mockResolvedValue(withEmergency(0.9)),
      });
      const res = await service.search({
        headers,
        query: dto({ query: 'help' }),
      });
      const q = emergencyQ(res);
      expect(q).not.toHaveProperty('parameter');
      expect(q.options).toEqual(
        [
          ['U-0', "I'm in danger right now"],
          ['U-1', 'Today'],
          ['U-2', 'This week'],
          ['U-3', 'Later'],
          ['U-4', 'Planning ahead'],
        ].map(([value, label]) => ({
          label,
          parameter: 'urgency',
          value,
          results_count: null,
        })),
      );
      expect(q.hotlines.map((h) => h.number)).toEqual(['988', '911']);
    });
    it('strong band critical, soft band high, otherwise the same emergency question; no question has level; options carry results_count null', async () => {
      const pop = await build({
        classify: jest.fn().mockResolvedValue(withEmergency(0.9)),
      }).service.search({ headers, query: dto({ query: 'help' }) });
      const soft = await build({
        classify: jest.fn().mockResolvedValue(withEmergency(0.3)),
      }).service.search({ headers, query: dto({ query: 'help' }) });
      // Lucas 2026-11-13 ("bring back the popup if the model is very sure"):
      // placement tells the bands apart (strong = popup, soft = before_results).
      // Stem, options and hotlines match.
      const strip = (q: ReturnType<typeof emergencyQ>) => ({
        ...q,
        placement: undefined,
      });
      expect(strip(emergencyQ(pop))).toEqual(strip(emergencyQ(soft)));
      expect(emergencyQ(pop).placement).toBe('popup');
      expect(emergencyQ(soft).placement).toBe('with_results');
      expect(emergencyQ(pop)).not.toHaveProperty('importance');
      expect(soft.clarification.questions[0].kind).toBe('emergency');
      expect(emergencyQ(pop)).not.toHaveProperty('level');
      for (const o of emergencyQ(pop).options) {
        expect(o).toHaveProperty('results_count', null);
      }
    });
    it('soft band -> emergency question, same shape as popup', async () => {
      const { service } = build({
        classify: jest.fn().mockResolvedValue(withEmergency(0.3)),
      });
      const res = await service.search({
        headers,
        query: dto({ query: 'help' }),
      });
      expect(res.clarification.questions[0].kind).toBe('emergency');
      expect(emergencyQ(res).placement).toBe('with_results');
    });
    it('caller U-0 with no text -> popup with hotlines, no options; results stay', async () => {
      const { service, searchHybrid } = build({});
      const res = await service.search({
        headers,
        query: dto({ urgency: 'U-0' }),
      });
      expect(searchHybrid).toHaveBeenCalledTimes(1);
      expect(res.search.hits.total).toEqual(12);
      const q = emergencyQ(res);
      expect(q.options).toEqual([]);
      expect(q.placement).toBe('popup');
      expect(q.hotlines.map((h) => h.number)).toEqual(['988', '911']);
      expect(res.clarification.questions[0].kind).toBe('emergency');
    });
    it('caller U-0 + clarify=never -> the popup stays', async () => {
      const { service } = build({});
      const res = await service.search({
        headers,
        query: dto({
          query: 'help',
          urgency: 'U-0',
          clarify: 'never',
        }),
      });
      expect(res.clarification.questions.map(questionKey)).toEqual([
        'emergency',
      ]);
    });
    it('urgency=U-0 (the "Yes" answer) -> hotlines, no options, results kept', async () => {
      const { service } = build({
        classify: jest.fn().mockResolvedValue(withEmergency(0.9)),
      });
      const res = await service.search({
        headers,
        query: dto({ query: 'help', urgency: 'U-0' }),
      });
      expect(emergencyQ(res).options).toEqual([]);
      expect(emergencyQ(res).hotlines.map((h) => h.number)).toEqual([
        '988',
        '911',
      ]);
      expect(res.search).toBeDefined();
    });

    it('popup band + caller U-3 -> no emergency question', async () => {
      const { service } = build({
        classify: jest.fn().mockResolvedValue(withEmergency(0.9)),
      });
      const res = await service.search({
        headers,
        query: dto({ query: 'help', urgency: 'U-3' }),
      });
      expect(emergencyQ(res)).toBeUndefined();
    });
    it('popup band + clarify=never -> only the emergency question', async () => {
      const { service } = build({
        classify: jest.fn().mockResolvedValue(withEmergency(0.9)),
      });
      const res = await service.search({
        headers,
        query: dto({ query: 'help', clarify: 'never' }),
      });
      expect(res.clarification.questions.map(questionKey)).toEqual([
        'emergency',
      ]);
    });
  });

  // ISS-2612: `taxonomy` is a hard filter (ADR 0039 Decision 5). A topic or
  // canonical page sends codes and no text: no classify call (Decision 14);
  // needs order and boost, never filter (Decision 18).
  describe('taxonomy (ISS-2612)', () => {
    it('taxonomy with no known name: no classify, codes reach the hybrid search as the hard scope', async () => {
      const { service, classify, searchHybrid } = build({});
      const res = await service.search({
        headers,
        query: dto({ taxonomy: ['BD-1800.2000', 'BD-1800.1500'] }),
      });
      expect(classify).not.toHaveBeenCalled();
      const call = searchHybrid.mock.calls[0][0];
      expect(call.query.taxonomy).toEqual(['BD-1800.2000', 'BD-1800.1500']);
      expect(call.query.query_type).toBe('hybrid');
      expect(call.selectedNeeds).toBeUndefined();
      expect(res.intent.query).toBeNull();
      expect(res.model_version).toBeNull();
    });

    describe('the danger check reads the name of a picked topic (ISS-3504)', () => {
      const named = (name: string) => jest.fn().mockResolvedValue([name]);
      const danger = (emergency: Record<string, unknown>) =>
        jest.fn().mockResolvedValue({
          ...okResult({ 'N-FOD': 0.9 }),
          signals: {
            needs: { status: 'ok', scores: { 'N-FOD': 0.9 } },
            emergency: { status: 'ok', ...emergency },
          },
        });
      const pick = (
        opts: Parameters<typeof build>[0],
        over: Record<string, unknown> = {},
      ) => {
        const built = build(opts);
        return built.service
          .search({
            headers,
            query: dto({ taxonomy: ['RP-1500.1400-800'], ...over }),
          })
          .then((res) => ({ ...built, res }));
      };
      const questionTypes = (res: any) =>
        res.clarification.questions.map((q: any) => q.type);

      it('a strong sign asks the emergency question and pins crisis lines', async () => {
        const { res, classify, searchHybrid } = await pick({
          namesOfCodes: named('Suicide Prevention Hotlines'),
          classify: danger({ score: 0.99 }),
        });
        expect(classify.mock.calls.map(([text]) => text)).toEqual([
          'Suicide Prevention Hotlines',
        ]);
        expect(questionTypes(res)).toEqual(['emergency']);
        expect(searchHybrid.mock.calls[0][0].crisisPins.count).toBe(3);
      });

      it('changes nothing else: no text, no guessed need', async () => {
        const { searchHybrid, res } = await pick({
          namesOfCodes: named('Suicide Prevention Hotlines'),
          classify: danger({ score: 0.99 }),
        });
        const call = searchHybrid.mock.calls[0][0];
        expect(call.query.query).toBe('');
        expect(call.needScores).toEqual([]);
        expect(res.intent).toMatchObject({ query: null, needs: [] });
      });

      it.each([
        ['Crisis Nurseries/Child Care', { score: 0.4 }],
        ['Food Poisoning Investigation', { score: 0.1, floor_hit: true }],
      ])('%s: a soft sign asks nothing', async (name, sign) => {
        const { res, searchHybrid } = await pick({
          namesOfCodes: named(name),
          classify: danger(sign),
        });
        expect(questionTypes(res)).toEqual([]);
        expect(searchHybrid.mock.calls[0][0].crisisPins).toBeUndefined();
      });

      it('typed words are checked, not the topic name beside them', async () => {
        const namesOfCodes = named('Suicide Prevention Hotlines');
        const { classify } = await pick({ namesOfCodes }, { query: 'food' });
        expect(namesOfCodes).not.toHaveBeenCalled();
        expect(classify.mock.calls.map(([text]) => text)).toEqual(['food']);
      });

      it.each([
        [
          'the name read fails',
          { namesOfCodes: jest.fn().mockRejectedValue(new Error('down')) },
        ],
        [
          'the danger check fails',
          {
            namesOfCodes: named('Suicide Prevention Hotlines'),
            classify: jest.fn().mockResolvedValue(errorResult()),
          },
        ],
      ])(
        '%s: the list is complete, and the answer is not stored',
        async (_name, opts) => {
          const { res } = await pick(opts);
          expect(res).not.toHaveProperty('partial');
          expect(isMarkedNotStorable(res)).toBe(true);
        },
      );
    });

    it('taxonomy alone: a clear need, so no which-need question', async () => {
      const { service } = build({});
      const res = await service.search({
        headers,
        query: dto({ taxonomy: ['BD-1800.2000'] }),
      });
      const needQuestions = (res.clarification?.questions ?? []).filter(
        (q) => q.type === 'need',
      );
      expect(needQuestions).toEqual([]);
    });

    it('taxonomy plus needs: no classify, the scope stays and the needs label and boost', async () => {
      const { service, classify, searchHybrid } = build({});
      await service.search({
        headers,
        query: dto({ taxonomy: ['BD-1800.2000'], needs: ['N-FOD-01'] }),
      });
      expect(classify).not.toHaveBeenCalled();
      const call = searchHybrid.mock.calls[0][0];
      expect(call.query.taxonomy).toEqual(['BD-1800.2000']);
      expect(call.query).not.toHaveProperty('needs');
      expect(call.selectedNeeds).toEqual(['N-FOD-01', 'N-FOD']);
      expect(call.needScores).toEqual([
        { code: 'N-FOD-01', tier: 'tier2', score: 1, picked: true },
        { code: 'N-FOD', tier: 'tier1', score: 1, picked: true },
      ]);
    });

    it('intent echoes taxonomy as sent, source caller, not expanded', async () => {
      const { service } = build({});
      const res = await service.search({
        headers,
        query: dto({ taxonomy: ['BD-1800', 'BD-1800.2000'] }),
      });
      expect(res.intent.taxonomy).toEqual([
        { value: 'BD-1800', source: 'caller' },
        { value: 'BD-1800.2000', source: 'caller' },
      ]);
    });

    it('intent has no taxonomy key when the request sent none', async () => {
      const { service } = build({});
      const res = await service.search({ headers, query: dto({}) });
      expect('taxonomy' in res.intent).toBe(false);
    });

    it('taxonomy with text: classify runs and the scope still holds', async () => {
      const { service, classify, searchHybrid } = build({});
      await service.search({
        headers,
        query: dto({ query: 'food pantry', taxonomy: ['BD-1800.2000'] }),
      });
      expect(classify).toHaveBeenCalledTimes(1);
      expect(searchHybrid.mock.calls[0][0].query.taxonomy).toEqual([
        'BD-1800.2000',
      ]);
    });
  });
});

// Lucas 2026-11-13 (question 14): AI classification off for a tenant.
// v2 reads its own field `ai_classification` of `search_config:<tenant>`;
// only exactly 'off' is off. `search_engine` is the v1 field and is ignored.
const TENANT_OFF: SearchConfigCache = { ai_classification: 'off' };
const TENANT_ON: SearchConfigCache = { ai_classification: 'on' };

describe('V2SearchService with AI classification off', () => {
  const strong = { 'N-HOU': 0.95, 'N-HOU-01': 0.99, 'N-FOD-01': 0.5 };
  const result = (emergencyScore: number) =>
    okResult(strong, {
      signals: {
        needs: { status: 'ok', scores: strong },
        urgency: { level: 'U-1', score: 0.85 },
        emergency: { status: 'ok', score: emergencyScore, floor_hit: false },
      },
    });

  it('the default is on: the model guess is used', async () => {
    const { service } = build({
      classify: jest.fn().mockResolvedValue(result(0.001)),
    });
    const res = await service.search({ headers, query: dto({ query: 'x' }) });
    expect(res.intent.needs.some((n) => n.source === 'inferred')).toBe(true);
    expect(res).not.toHaveProperty('optional_questions_off');
  });
  it('off: classify runs once, no need guess, no boost, no question', async () => {
    const { service, classify, searchHybrid } = build({
      classify: jest.fn().mockResolvedValue(result(0.001)),
      searchConfig: TENANT_OFF,
    });
    const res = await service.search({
      headers,
      query: dto({ query: 'x' }),
    });
    expect(classify).toHaveBeenCalledTimes(1);
    expect(res.intent.needs).toEqual([]);
    expect(res.intent.urgency).toEqual({
      value: 'U-X',
      source: 'default',
      state: 'drop',
    });
    expect(res.clarification.questions).toEqual([]);
    expect(res).toHaveProperty('optional_questions_off', true);
    const arg = searchHybrid.mock.calls[0][0];
    expect(arg.needScores).toEqual([]);
    expect(arg).not.toHaveProperty('countCodes');
    expect(res.model_version).toBe('mv-1');
  });
  it('off: the emergency question and hotlines still appear', async () => {
    const { service } = build({
      classify: jest.fn().mockResolvedValue(result(0.9)),
      searchConfig: TENANT_OFF,
    });
    const res = await service.search({
      headers,
      query: dto({ query: 'x' }),
    });
    expect(res.clarification.questions.map(questionKey)).toEqual(['emergency']);
    expect(
      res.clarification.questions[0].hotlines.map((h) => h.number),
    ).toEqual(['988', '911']);
  });
  it('off: caller needs still boost', async () => {
    const { service, searchHybrid } = build({
      classify: jest.fn().mockResolvedValue(result(0.001)),
      searchConfig: TENANT_OFF,
    });
    await service.search({
      headers,
      query: dto({ query: 'x', needs: ['N-FOD-01'] }),
    });
    const arg = searchHybrid.mock.calls[0][0];
    expect(arg.needScores).toEqual([
      { code: 'N-FOD-01', tier: 'tier2', score: 1, picked: true },
      { code: 'N-FOD', tier: 'tier1', score: 1, picked: true },
    ]);
    expect(arg.selectedNeeds).toEqual(['N-FOD-01', 'N-FOD']);
  });

  describe('where the setting comes from (tenant setting only)', () => {
    const classifyArg = (m: jest.Mock) => m.mock.calls[0][2];
    const guessUsed = (res: { intent: { needs: { source: string }[] } }) =>
      res.intent.needs.some((n) => n.source === 'inferred');

    it('reads the setting for the request tenant through getSearchConfig', async () => {
      const { service, getSearchConfig } = build({});
      await service.search({ headers, query: dto({ query: 'x' }) });
      expect(getSearchConfig).toHaveBeenCalledWith(headers['x-tenant-id']);
    });
    it('no setting in the Redis value: AI classification stays on', async () => {
      const { service, classify } = build({
        classify: jest.fn().mockResolvedValue(result(0.001)),
        searchConfig: {},
      });
      const res = await service.search({ headers, query: dto({ query: 'x' }) });
      expect(classifyArg(classify)).toBe('on');
      expect(guessUsed(res)).toBe(true);
    });
    it('a v1 hybrid or classic tenant (search_engine) stays on in v2', async () => {
      for (const search_engine of ['hybrid', 'classic'] as const) {
        const { service, classify } = build({
          classify: jest.fn().mockResolvedValue(result(0.001)),
          searchConfig: { search_engine },
        });
        const res = await service.search({
          headers,
          query: dto({ query: 'x' }),
        });
        expect(classifyArg(classify)).toBe('on');
        expect(guessUsed(res)).toBe(true);
      }
    });
    it('only exactly off is off: null, unknown and on stay on', async () => {
      for (const ai_classification of [null, 'OFF', 'maybe', 'on']) {
        const { service, classify } = build({
          classify: jest.fn().mockResolvedValue(result(0.001)),
          searchConfig: { ai_classification } as SearchConfigCache,
        });
        await service.search({ headers, query: dto({ query: 'x' }) });
        expect(classifyArg(classify)).toBe('on');
      }
    });
    it('tenant setting ai_classification: on', async () => {
      const { service, classify } = build({
        classify: jest.fn().mockResolvedValue(result(0.001)),
        searchConfig: TENANT_ON,
      });
      await service.search({ headers, query: dto({ query: 'x' }) });
      expect(classifyArg(classify)).toBe('on');
    });
    it('tenant setting off: off, with no request parameter', async () => {
      const { service, classify } = build({
        classify: jest.fn().mockResolvedValue(result(0.001)),
        searchConfig: TENANT_OFF,
      });
      const res = await service.search({ headers, query: dto({ query: 'x' }) });
      expect(classifyArg(classify)).toBe('off');
      expect(guessUsed(res)).toBe(false);
    });
    it('a classify=off sent by a caller changes nothing: classify stays on', async () => {
      const { service, classify } = build({
        classify: jest.fn().mockResolvedValue(result(0.001)),
        searchConfig: TENANT_ON,
      });
      const res = await service.search({
        headers,
        query: dto({ query: 'x', classify: 'off' } as never),
      });
      expect(classifyArg(classify)).toBe('on');
      expect(guessUsed(res)).toBe(true);
    });
    it('the tenant setting off still turns the need guess off, with no request parameter', async () => {
      const { service, classify } = build({
        classify: jest.fn().mockResolvedValue(result(0.001)),
        searchConfig: TENANT_OFF,
      });
      const res = await service.search({
        headers,
        query: dto({ query: 'x', classify: 'on' } as never),
      });
      expect(classifyArg(classify)).toBe('off');
      expect(guessUsed(res)).toBe(false);
    });
  });
});

describe('hasContentWord', () => {
  it.each(['i', 'a', 'ok', 'OK', 'okay', '123', '?', '', 'I am', 'a 1', '😀'])(
    'no content word in %p',
    (q) => expect(hasContentWord(q, 'en')).toBe(false),
  );
  it.each(['help', 'kill myself', 'rent', 'comida', 'ab1', '救命'])(
    'content word in %p',
    (q) => expect(hasContentWord(q, 'en')).toBe(true),
  );
  it('uses the request language list; a language with no list counts any 2-letter token', () => {
    expect(hasContentWord('yo', 'en')).toBe(true);
    expect(hasContentWord('de la', 'es')).toBe(false);
    expect(hasContentWord('de la', 'fr')).toBe(true);
  });
});

describe('V2SearchService soft card needs a content word', () => {
  const soft = (): ClassifyResult =>
    okResult(
      {},
      {
        signals: {
          needs: { status: 'ok', scores: {} },
          emergency: { status: 'ok', score: 0.3, floor_hit: false },
        },
      },
    );
  const floor = (): ClassifyResult =>
    okResult(
      {},
      {
        signals: {
          needs: { status: 'ok', scores: {} },
          emergency: { status: 'ok', score: 0.1, floor_hit: true },
        },
      },
    );
  const hasCard = async (query: string, r: ClassifyResult) => {
    const { service } = build({ classify: jest.fn().mockResolvedValue(r) });
    const res = await service.search({ headers, query: dto({ query }) });
    return res.clarification.questions.some((q) => q.kind === 'emergency');
  };
  it.each(['i', 'a', 'ok', '123', '?'])('%p: soft band, no card', async (q) => {
    expect(await hasCard(q, soft())).toBe(false);
  });
  it('help: soft band, card', async () => {
    expect(await hasCard('help', soft())).toBe(true);
  });
  it('a floor hit shows the card even without a content word', async () => {
    expect(await hasCard('i', floor())).toBe(true);
  });
});

describe('V2SearchService weak match (ISS-2796, Lucas 2026-11-18)', () => {
  const quiet = { keyword_top: 0.4, vector_top: 0.3 };
  const hit = (id: string) => ({ _id: id, _score: null, _source: {} });
  // A first-call response with hits, judges and a facet, to show what is cut.
  const firstResponse = (judges: unknown = quiet) =>
    ({
      search: {
        took: 1,
        timed_out: false,
        _shards: {},
        hits: {
          total: { value: 7, relation: 'eq' },
          max_score: null,
          hits: [hit('a'), hit('b')],
        },
      },
      facets: [{ name: 'f' }],
      relevance_cutoff: { applied: true },
      ...(judges ? { judges } : {}),
    }) as unknown as SearchResponse;
  const secondResponse = (
    total: number,
    needCounts?: Record<string, number>,
    hits: unknown[] = [],
  ) =>
    ({
      search: {
        took: 2,
        timed_out: false,
        _shards: {},
        hits: { total: { value: total, relation: 'eq' }, hits },
      },
      facets: [],
      ...(needCounts && { needCounts }),
    }) as unknown as SearchResponse;
  const weakClassify = () =>
    jest.fn().mockResolvedValue(okResult({ 'N-FOD': 0.1 }));
  const text = 'blorptastic zzz';
  const questionIds = (r: {
    clarification: { questions: { kind: string; about: string }[] };
  }) => r.clarification.questions.map(questionKey);

  describe('(a) weak, no needs', () => {
    it('sends empty pins with include_pins=true, whatever the read returned', async () => {
      const search = jest
        .fn()
        .mockResolvedValueOnce({
          ...firstResponse(),
          pins: [{ id: 'a', lat: 1, lng: 2, name: null, needs: [] }],
        })
        .mockResolvedValueOnce(secondResponse(40, { 'N-FOD': 5 }));
      const { service } = build({ classify: weakClassify(), search });
      const res = await service.search({
        headers,
        query: dto({ query: text, include_pins: 'true' } as never),
      });
      expect(res.weak_match).toBe(true);
      expect(res.pins).toEqual([]);
    });

    it('returns no results; asks no_match; counts from a second call', async () => {
      const search = jest
        .fn()
        .mockResolvedValueOnce(firstResponse())
        .mockResolvedValueOnce(
          secondResponse(40, { 'N-HOU': 10, 'N-FOD': 5, 'N-MON': 0 }),
        );
      const { service } = build({ classify: weakClassify(), search });
      const res = await service.search({
        headers,
        query: dto({ query: text, page: 2, limit: 10 } as never),
      });
      expect(res.weak_match).toBe(true);
      expect(res.search.hits.hits).toEqual([]);
      expect(res.search.hits.total).toEqual({ value: 0, relation: 'eq' });
      expect(res.clarification.phone_line?.number).toBe('211');
      expect(res).not.toHaveProperty('judges');
      expect(res).not.toHaveProperty('needCounts');
      expect(questionIds(res)).toEqual(['no_match']);
      // The areas with services keep their counts and lead.
      const q = res.clarification.questions[0];
      expect(
        q.options.slice(0, 2).map((o) => [o.value, o.results_count]),
      ).toEqual([
        ['N-HOU', 10],
        ['N-FOD', 5],
      ]);
      expect(search).toHaveBeenCalledTimes(2);
      const second = search.mock.calls[1][0];
      expect(second.query.query).toBe('');
      expect(second.query.relevance_cutoff).toBe('off');
      expect(second.query.limit).toBe(1);
      expect(second.query.page).toBe(1);
      expect(second).not.toHaveProperty('queryVector');
      expect(second.needScores).toEqual([]);
      expect(second.countCodes).toHaveLength(TIER1_CODES.length);
      expect(second).not.toHaveProperty('needFilter');
    });

    it('the default top areas lead the no_match question; an area with no services goes last', async () => {
      const search = jest
        .fn()
        .mockResolvedValueOnce(firstResponse())
        .mockResolvedValueOnce(
          secondResponse(40, {
            'N-HLT': 5390,
            'N-REL': 4022,
            'N-HOU': 10,
            'N-FOD': 5,
            'N-MON': 3,
          }),
        );
      const { service } = build({ classify: weakClassify(), search });
      const res = await service.search({
        headers,
        query: dto({ query: text }),
      });
      const options = res.clarification.questions[0].options;
      expect(options.slice(0, 3).map((o) => o.value)).toEqual([
        'N-HOU',
        'N-FOD',
        'N-MON',
      ]);
      expect(options[options.length - 1].results_count).toBe(0);
    });

    it('a used urgency boosts the first call only, never the text-free second call (ISS-2867)', async () => {
      const search = jest
        .fn()
        .mockResolvedValueOnce(firstResponse())
        .mockResolvedValueOnce(secondResponse(40, { 'N-HOU': 10 }));
      const { service } = build({ classify: weakClassify(), search });
      const res = await service.search({
        headers,
        query: dto({ query: text, urgency: 'U-1' } as never),
      });
      expect(res.weak_match).toBe(true);
      expect(search).toHaveBeenCalledTimes(2);
      expect(search.mock.calls[0][0].urgencyBoost).toEqual({
        code: 'U-1',
        score: 1,
      });
      expect(search.mock.calls[1][0]).not.toHaveProperty('urgencyBoost');
    });

    it('question stays with every count 0 (no sune_needs on any document)', async () => {
      const search = jest
        .fn()
        .mockResolvedValueOnce(firstResponse())
        .mockResolvedValueOnce(secondResponse(40, {}));
      const { service } = build({ classify: weakClassify(), search });
      const res = await service.search({
        headers,
        query: dto({ query: text }),
      });
      expect(res.weak_match).toBe(true);
      expect(questionIds(res)).toEqual(['no_match']);
      expect(res.search.hits.hits).toEqual([]);
    });

    it('clarify=never: no second call, no question', async () => {
      const search = jest.fn().mockResolvedValueOnce(firstResponse());
      const { service } = build({ classify: weakClassify(), search });
      const res = await service.search({
        headers,
        query: dto({ query: text, clarify: 'never' }),
      });
      expect(res.weak_match).toBe(true);
      expect(search).toHaveBeenCalledTimes(1);
      expect(res.clarification.questions).toEqual([]);
      expect(res.search.hits.hits).toEqual([]);
    });

    it('the second call keeps the filters and maps index errors to a 400', async () => {
      const search = jest
        .fn()
        .mockResolvedValueOnce(firstResponse())
        .mockRejectedValueOnce(
          Object.assign(new Error('index_not_found_exception'), {
            meta: { body: { error: { type: 'index_not_found_exception' } } },
          }),
        );
      const { service } = build({ classify: weakClassify(), search });
      await expect(
        service.search({ headers, query: dto({ query: text }) }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('(b) weak, caller sent needs', () => {
    const quietJudges = { keyword_top: 0.4, vector_top: 0.3 };
    const loudJudges = { keyword_top: 5, vector_top: 0.9 };
    const run = async (query: Record<string, unknown>) => {
      const search = jest.fn().mockResolvedValue(firstResponse());
      const { service } = build({ classify: weakClassify(), search });
      const res = await service.search({
        headers,
        query: dto({ query: text, ...query } as never),
      });
      return { res, search, call: search.mock.calls[0][0] };
    };

    it('one search with a fusion plan; no need filter; its hits are the result', async () => {
      const { res, search, call } = await run({ needs: ['N-HOU', 'N-FOD'] });
      expect(search).toHaveBeenCalledTimes(1);
      expect(call).not.toHaveProperty('needFilter');
      expect(planUnder(call.fusion, quietJudges)).toEqual({
        textWeight: 0.25,
        cut: 'never',
      });
      expect(res.weak_match).toBe(true);
      expect(res.search.hits.hits.map((h) => h._id)).toEqual(['a', 'b']);
      expect(res).not.toHaveProperty('judges');
      expect(questionIds(res)).not.toContain('no_match');
    });

    it('the picked needs are marked as picks; the urgency boost stays', async () => {
      const { call } = await run({ needs: ['N-FOD'], urgency: 'U-1' });
      expect(call.needScores).toEqual([
        expect.objectContaining({ code: 'N-FOD', score: 1, picked: true }),
      ]);
      expect(call.urgencyBoost).toEqual({ code: 'U-1', score: 1 });
    });

    it('a pick with trusted judges: need list 2, text 1, name lift 1, tie-aware needs, the cut stays', async () => {
      const { call } = await run({ needs: ['N-FOD'] });
      const pickedPlan = {
        textWeight: 1,
        needWeight: 2,
        nameLiftWeight: 1,
        tieAwareNeeds: true,
        cut: 'always',
      };
      expect(planUnder(call.fusion, loudJudges)).toEqual(pickedPlan);
      expect(planUnder(call.fusion, undefined)).toEqual(pickedPlan);
    });

    describe('no pick: the words are found, but the meaning is unsure', () => {
      const unsureMeaning = { keyword_top: 53, vector_top: 0.5 };
      const defaultPlan = { textWeight: 1, cut: 'always' };

      it('the meaning lists weigh 0.25, the words keep their full vote', async () => {
        const { call } = await run({ clarify: 'never' });
        expect(planUnder(call.fusion, unsureMeaning)).toEqual({
          textWeight: 1,
          meaningWeight: 0.25,
          cut: 'always',
        });
      });

      it('a sure meaning or no judges keep the default plan', async () => {
        const { call } = await run({ clarify: 'never' });
        expect(planUnder(call.fusion, loudJudges)).toEqual(defaultPlan);
        expect(planUnder(call.fusion, undefined)).toEqual(defaultPlan);
      });

      it('danger keeps the default plan: the crisis services lead', async () => {
        const search = jest.fn().mockResolvedValue(firstResponse());
        const { service } = build({
          classify: jest.fn().mockResolvedValue(
            okResult(
              {},
              {
                signals: {
                  needs: { status: 'ok', scores: { 'N-FOD': 0.1 } },
                  emergency: { status: 'ok', score: 0.99, floor_hit: false },
                },
              },
            ),
          ),
          search,
        });
        await service.search({ headers, query: dto({ query: text }) });
        const [[call]] = search.mock.calls;
        expect(call.crisisPins).toBeDefined();
        expect(planUnder(call.fusion, unsureMeaning)).toEqual(defaultPlan);
      });

      it('a pick keeps the picked plan', async () => {
        const { call } = await run({ needs: ['N-FOD'] });
        expect(planUnder(call.fusion, unsureMeaning)).toEqual(
          planUnder(call.fusion, loudJudges),
        );
      });
    });

    it('no pick: weak text keeps the default plan', async () => {
      const { call } = await run({ clarify: 'never' });
      expect(planUnder(call.fusion, quietJudges)).toEqual({
        textWeight: 1,
        cut: 'always',
      });
    });
  });

  describe('(c) not weak', () => {
    it.each([
      ['keyword at 1', { keyword_top: 1, vector_top: 0 }, { 'N-FOD': 0.1 }],
      [
        'vector at 0.55',
        { keyword_top: 0, vector_top: 0.55 },
        { 'N-FOD': 0.1 },
      ],
      ['need at 0.9', quiet, { 'N-FOD': 0.9 }],
    ])(
      '%s: one call, weak_match false, results kept',
      async (_n, judges, scores) => {
        const search = jest.fn().mockResolvedValue(firstResponse(judges));
        const { service } = build({
          classify: jest.fn().mockResolvedValue(okResult(scores)),
          search,
        });
        const res = await service.search({
          headers,
          query: dto({ query: text }),
        });
        expect(search).toHaveBeenCalledTimes(1);
        expect(res.weak_match).toBe(false);
        expect(res.search.hits.hits).toHaveLength(2);
        expect(res).toHaveProperty('relevance_cutoff');
      },
    );

    it('no text: weak_match false', async () => {
      const { service } = build({});
      const res = await service.search({ headers, query: dto({ query: '' }) });
      expect(res.weak_match).toBe(false);
    });

    it('classify error: never weak', async () => {
      const search = jest.fn().mockResolvedValue(firstResponse());
      const { service } = build({
        classify: jest.fn().mockResolvedValue(errorResult()),
        search,
      });
      const res = await service.search({
        headers,
        query: dto({ query: text }),
      });
      expect(res.weak_match).toBe(false);
      expect(search).toHaveBeenCalledTimes(1);
    });

    it('AI classification off: never weak', async () => {
      const search = jest.fn().mockResolvedValue(firstResponse());
      const { service } = build({
        classify: weakClassify(),
        search,
        searchConfig: { ai_classification: 'off' } as SearchConfigCache,
      });
      const res = await service.search({
        headers,
        query: dto({ query: text }),
      });
      expect(res.weak_match).toBe(false);
    });

    it('caller urgency U-0: never weak', async () => {
      const search = jest.fn().mockResolvedValue(firstResponse());
      const { service } = build({ classify: weakClassify(), search });
      const res = await service.search({
        headers,
        query: dto({ query: text, urgency: 'U-0' }),
      });
      expect(res.weak_match).toBe(false);
    });

    it('a text with no content word is weak on the keyword judge even with a loud keyword list', async () => {
      const search = jest
        .fn()
        .mockResolvedValueOnce(
          firstResponse({ keyword_top: 500, vector_top: 0.3 }),
        )
        .mockResolvedValueOnce(secondResponse(0, {}));
      const { service } = build({ classify: weakClassify(), search });
      const res = await service.search({
        headers,
        query: dto({ query: 'the of' }),
      });
      expect(res.weak_match).toBe(true);
    });
  });

  describe('(d) no judges', () => {
    it('the non-fused path returns no judges: not weak, one call', async () => {
      const search = jest.fn().mockResolvedValue(firstResponse(null));
      const { service } = build({ classify: weakClassify(), search });
      const res = await service.search({
        headers,
        query: dto({ query: text }),
      });
      expect(res.weak_match).toBe(false);
      expect(search).toHaveBeenCalledTimes(1);
      expect(res.search.hits.hits).toHaveLength(2);
    });
  });

  describe('(e) judges never appear in the body', () => {
    it('weak and not weak, with and without needs', async () => {
      for (const needs of [undefined, ['N-HOU']]) {
        for (const judges of [quiet, { keyword_top: 9, vector_top: 0.9 }]) {
          const search = jest
            .fn()
            .mockResolvedValueOnce(firstResponse(judges))
            .mockResolvedValue(secondResponse(1, {}));
          const { service } = build({ classify: weakClassify(), search });
          const res = await service.search({
            headers,
            query: dto({ query: text, ...(needs && { needs }) }),
          });
          expect(JSON.stringify(res)).not.toContain('judges');
          expect(JSON.stringify(res)).not.toContain('needCounts');
        }
      }
    });
  });
});

describe('V2SearchService area search (region, PR #313)', () => {
  const king = {
    id: 'county:53033',
    type: 'county',
    name: 'King County',
    state: 'WA',
  } as RegionSummaryDto;

  it('passes the area to searchHybrid and returns resolved_location', async () => {
    const getSummaries = jest.fn().mockResolvedValue([king]);
    const { service, searchHybrid } = build({
      getSummaries,
      searchConfig: { radius_match: 'serving' },
    });
    const result = await service.search({
      headers,
      query: dto({ query: 'food', region: ['county:53033'], distance: 10 }),
    });
    expect(getSummaries).toHaveBeenCalledWith(['county:53033']);
    const call = searchHybrid.mock.calls[0][0];
    expect(call.area).toEqual({
      regionIds: ['county:53033'],
      distance: 10,
      radiusMatch: 'serving',
      unlocated: 'virtual',
      reach: [{ type: 'Polygon', coordinates: [] }],
      outlines: [null],
    });
    // Ranking is the same at every radius: the area carries the distance.
    expect(call.query.distance).toBe(0);
    expect(result.resolved_location).toEqual({
      regions: [king],
      distance: 10,
      radius_match: 'serving',
      unlocated: 'virtual',
    });
  });

  it('V2_REGION_DISTANCE=false sends no outlines to searchHybrid', async () => {
    const { service, searchHybrid } = build({
      getSummaries: jest.fn().mockResolvedValue([king]),
      config: { V2_REGION_DISTANCE: 'false' },
    });
    await service.search({
      headers,
      query: dto({ query: 'food', region: ['county:53033'] }),
    });
    expect(searchHybrid.mock.calls[0][0].area.outlines).toBeUndefined();
  });

  // The early stage builds its filters before the Region is resolved, so an
  // area search must not start it: its lists would ignore the area.
  it('starts no early retrieval for an area search and sends no early handle', async () => {
    const { service, searchHybrid, startEarlyRetrieval } = build({
      getSummaries: jest.fn().mockResolvedValue([king]),
    });
    await service.search({
      headers,
      query: dto({ query: 'food', region: ['county:53033'] }),
    });
    expect(startEarlyRetrieval).not.toHaveBeenCalled();
    expect(searchHybrid.mock.calls[0][0]).not.toHaveProperty('early');
  });

  it('uses the caller radius_match and unlocated over the tenant defaults', async () => {
    const { service, searchHybrid } = build({
      getSummaries: jest.fn().mockResolvedValue([king]),
      searchConfig: {
        radius_match: 'located',
        unlocated_in_area_search: 'all',
      },
    });
    const result = await service.search({
      headers,
      query: dto({
        query: 'food',
        region: ['county:53033'],
        area_match: 'located',
        radius_match: 'serving',
        unlocated: 'none',
      }),
    });
    expect(searchHybrid.mock.calls[0][0].area).toEqual({
      regionIds: ['county:53033'],
      distance: 0,
      radiusMatch: 'serving',
      unlocated: 'none',
      outlines: [null],
    });
    expect(result.resolved_location).toMatchObject({
      radius_match: 'serving',
      unlocated: 'none',
    });
  });

  it('rejects an unknown region with a 400 and does not search', async () => {
    const { service, searchHybrid } = build({
      getSummaries: jest
        .fn()
        .mockRejectedValue(new BadRequestException('unknown region')),
    });
    await expect(
      service.search({
        headers,
        query: dto({ query: 'food', region: ['county:99999'] }),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(searchHybrid).not.toHaveBeenCalled();
  });

  it('leaves a search with no region unchanged', async () => {
    const { service, searchHybrid, getSummaries } = build({});
    const result = await service.search({
      headers,
      query: dto({ query: 'food' }),
    });
    expect(getSummaries).not.toHaveBeenCalled();
    expect(searchHybrid.mock.calls[0][0]).not.toHaveProperty('area');
    expect(result).not.toHaveProperty('resolved_location');
  });
});

// `getSearchConfig` marks the empty config that stands in for a failed Redis
// read. An answer built on it must not stay in a shared cache.
describe('V2SearchService with a failed tenant config read', () => {
  const unread = () => markNotStorable({} as SearchConfigCache);

  it('search is not storable', async () => {
    const { service } = build({ searchConfig: unread() });
    const res = await service.search({
      headers,
      query: dto({ query: 'help' }),
    });
    expect(isMarkedNotStorable(res)).toBe(true);
  });

  it.each(['rent', ''])('pins for query %p are not storable', async (query) => {
    const { service } = build({ searchConfig: unread() });
    const res = await service.pins({ headers, query: dto({ query }) });
    expect(isMarkedNotStorable(res)).toBe(true);
  });

  it.each(['rent', ''])(
    'pins for query %p stay storable when the read worked',
    async (query) => {
      const { service } = build({ searchConfig: {} });
      const res = await service.pins({ headers, query: dto({ query }) });
      expect(isMarkedNotStorable(res)).toBe(false);
    },
  );
});

describe('V2SearchService.pins', () => {
  const pinsResponse = {
    total: 1,
    truncated: false,
    pins: [
      {
        id: 'a',
        service_at_location_id: 's1',
        name: 'Food Bank',
        physical_address: null,
        coordinates: [-122, 47] as [number, number],
      },
    ],
  };
  const v2Pins = {
    total: 1,
    truncated: false,
    pins: [
      {
        id: 'a',
        service_at_location_id: 's1',
        name: 'Food Bank',
        physical_address: null,
        lat: 47,
        lng: -122,
      },
    ],
  };

  it('pins of an area keep services with no map point as virtual, whatever the tenant setting', async () => {
    const { service, searchPins } = build({
      searchConfig: { unlocated_in_area_search: 'none' } as never,
    });

    await service.pins({
      headers,
      query: dto({ query: 'food', region: ['county:53033'] }),
    });

    expect(searchPins.mock.calls[0][0].area).toMatchObject({
      regionIds: ['county:53033'],
      unlocated: 'virtual',
    });
  });

  it('asks for hybrid pins with v2 rules, the region and no v2-only fields', async () => {
    const searchPins = jest.fn().mockResolvedValue(pinsResponse);
    const { service, classify, startEarlyRetrieval } = build({ searchPins });

    const result = await service.pins({
      headers,
      query: dto({
        query: 'food',
        taxonomy: ['BH-1800'],
        region: ['county:53033'],
        area_match: 'located',
        unlocated: 'none',
        needs: ['N-HOU-02'],
        urgency: 'U-1',
        clarify: 'never',
      }),
    });

    expect(result).toEqual(v2Pins);
    const sent = searchPins.mock.calls[0][0];
    expect(sent.query).toMatchObject({
      query: 'food',
      query_type: 'hybrid',
      taxonomy: ['BH-1800'],
      region: ['county:53033'],
      area_match: 'located',
      unlocated: 'none',
    });
    for (const key of [
      'needs',
      'passed_needs',
      'not_needed',
      'unanswered',
      'crisis',
      'urgency',
      'questions',
      'classify',
    ]) {
      expect(sent.query).not.toHaveProperty(key);
    }
    // A text query classifies, so the need list matches `search` (plan rule 7).
    expect(classify).toHaveBeenCalledTimes(1);
    expect(startEarlyRetrieval).not.toHaveBeenCalled();
  });

  describe('the lists Best and All', () => {
    const calls = async (
      params: Record<string, unknown>,
      cutoffWindow?: string,
    ) => {
      const { service, searchHybrid, searchPins } = build({
        cutoffWindow,
        classify: jest.fn().mockResolvedValue(okResult({ 'N-FOD': 0.9 })),
      });
      const query = dto({ query: 'food', ...params } as never);
      await service.search({ headers, query });
      await service.pins({ headers, query });
      return {
        page: searchHybrid.mock.calls[0][0],
        pins: searchPins.mock.calls[0][0],
      };
    };

    it.each([
      [undefined, 'best'],
      ['on', 'best'],
      ['loose', 'all'],
    ])(
      'relevance_cutoff=%s asks the page and the pins for %s',
      async (relevance_cutoff, wanted) => {
        const { page, pins } = await calls({ relevance_cutoff });
        expect([page.list, pins.list]).toEqual([wanted, wanted]);
        expect(page.query.relevance_cutoff).toBe('on');
        expect(pins.query.relevance_cutoff).toBe('on');
      },
    );

    it.each([
      ['on', 'best'],
      ['loose', 'all'],
    ])(
      'a tenant with cutoff_window off has the same list for relevance_cutoff=%s',
      async (relevance_cutoff, wanted) => {
        const { page, pins } = await calls({ relevance_cutoff }, 'off');
        expect([page.list, pins.list]).toEqual([wanted, wanted]);
      },
    );

    it.each([
      ['relevance_cutoff=off', { relevance_cutoff: 'off' }, undefined],
      ['cutoff_window=off', {}, 'off'],
    ])('%s has no list', async (_name, params, cutoffWindow) => {
      const { page, pins } = await calls(params, cutoffWindow);
      expect(page).not.toHaveProperty('list');
      expect(pins).not.toHaveProperty('list');
      expect(page.query.relevance_cutoff).toBe('off');
    });

    it('the pins rank and cut with what the page reads', async () => {
      const { page, pins } = await calls({ needs: ['N-FOD'] });
      expect(pins.needScores).toEqual(page.needScores);
      expect(pins.selectedNeeds).toEqual(page.selectedNeeds);
      expect(pins.eligibility).toEqual(page.eligibility);
      expect(pins.crisisPins).toEqual(page.crisisPins);
      const strong = { keyword_top: 100, vector_top: 0.8 };
      expect(planUnder(pins.fusion, strong)).toEqual(
        planUnder(page.fusion, strong),
      );
    });

    it('needs=N-X is no pick, on the page and on the pins', async () => {
      const { page, pins } = await calls({ needs: ['N-X'] });
      const strong = { keyword_top: 100, vector_top: 0.8 };
      expect(planUnder(pins.fusion, strong)).toEqual(
        planUnder(page.fusion, strong),
      );
    });

    it('a search that shows no results has no pins', async () => {
      const { service, searchPins } = build({});
      await service.pins({ headers, query: dto({ query: 'xq zzv' }) });
      const { emptyUnder } = searchPins.mock.calls[0][0];
      expect(isWeakMatch({ keyword_top: 0, vector_top: 0.1 }, emptyUnder)).toBe(
        true,
      );
      expect(
        isWeakMatch({ keyword_top: 100, vector_top: 0.8 }, emptyUnder),
      ).toBe(false);
    });

    it('a blank search has no list to pick', async () => {
      const { page, pins } = await calls({ query: '' });
      expect(page.query.relevance_cutoff).toBe('off');
      expect(pins).not.toHaveProperty('list');
    });
  });

  describe('the need filter (pins = the places of the list)', () => {
    const sentFor = async (params: Record<string, unknown>) => {
      const { service, searchPins } = build({
        classify: jest
          .fn()
          .mockResolvedValue(okResult({ 'N-FOD': 0.9, 'N-HOU': 0.8 })),
      });
      await service.pins({
        headers,
        query: dto({ query: 'food', ...params } as never),
      });
      return searchPins.mock.calls[0][0];
    };
    const needs = ['N-FOD', 'N-HOU-02'];

    it('sends the pins the same text form as the list', async () => {
      const sent = await sentFor({ query: 'Food  Pantry?' });
      expect(sent.query.query).toBe('food pantry');
    });

    it('need_tab keeps only the members of that tab, as the list tab does', async () => {
      const sent = await sentFor({ needs, need_tab: 'N-FOD' });
      expect(sent.memberNeeds).toEqual([['N-FOD']]);
      expect(sent.memberStrong).toBe(true);
      expect(sent.selectedNeeds).toEqual(['N-FOD']);
      expect(sent.needScores.map((n: { code: string }) => n.code)).toEqual([
        'N-FOD',
      ]);
      expect(sent.query).not.toHaveProperty('need_tab');
    });

    it('all_needs keeps the services that serve every picked area', async () => {
      const sent = await sentFor({ needs, need_tab: 'all_needs' });
      expect(sent.memberNeeds).toEqual([['N-FOD'], ['N-HOU-02']]);
      expect(sent.memberStrong).toBe(true);
    });

    it.each([undefined, 'all_results', 'N-TRN'])(
      'need_tab=%s ranks and cuts with the picks but filters nothing',
      async (need_tab) => {
        const sent = await sentFor({ needs, need_tab });
        expect(sent).not.toHaveProperty('memberNeeds');
        expect(sent).not.toHaveProperty('memberStrong');
        expect(sent.selectedNeeds).toEqual(['N-FOD', 'N-HOU-02', 'N-HOU']);
        expect(sent.fusion.plan).toMatchObject({ tieAwareNeeds: true });
      },
    );

    it('need_tab with no pick changes nothing', async () => {
      const sent = await sentFor({ need_tab: 'N-FOD' });
      expect(sent).not.toHaveProperty('memberNeeds');
      expect(sent).not.toHaveProperty('selectedNeeds');
    });
  });

  it('P9. pins with a failed classify: no need boost, the pins still return', async () => {
    const searchPins = jest.fn().mockResolvedValue(pinsResponse);
    const { service } = build({
      classify: jest.fn().mockResolvedValue(errorResult()),
      searchPins,
    });
    const result = await service.pins({
      headers,
      query: dto({ query: 'rent' }),
    });
    expect(result).toEqual(v2Pins);
    expect(searchPins.mock.calls[0][0].needScores ?? []).toEqual([]);
  });

  it('P10. pins with tenant ai_classification off: classify gets off, no need boost', async () => {
    const searchPins = jest.fn().mockResolvedValue(pinsResponse);
    const { service, classify } = build({
      classify: jest.fn().mockResolvedValue(okResult({ 'N-HOU-02': 0.99 })),
      searchConfig: TENANT_OFF,
      searchPins,
    });
    await service.pins({ headers, query: dto({ query: 'rent' }) });
    expect(classify.mock.calls[0][2]).toBe('off');
    expect(searchPins.mock.calls[0][0].needScores ?? []).toEqual([]);
  });

  it('P8. text pins get the same needScores as search; empty text does not classify', async () => {
    const classify = jest
      .fn()
      .mockResolvedValue(okResult({ 'N-HOU-02': 0.99, 'N-HOU': 0.95 }));
    const searchPins = jest.fn().mockResolvedValue(pinsResponse);
    const { service, searchHybrid } = build({ classify, searchPins });

    await service.pins({ headers, query: dto({ query: 'rent' }) });
    await service.search({ headers, query: dto({ query: 'rent' }) });
    expect(searchPins.mock.calls[0][0].needScores).toEqual(
      searchHybrid.mock.calls[0][0].needScores,
    );
    expect(searchPins.mock.calls[0][0].needScores).toEqual([
      { code: 'N-HOU-02', tier: 'tier2', score: 0.99 },
    ]);

    classify.mockClear();
    await service.pins({ headers, query: dto({ query: '' }) });
    expect(classify).not.toHaveBeenCalled();
    expect(searchPins.mock.calls[1][0].needScores).toEqual([]);
  });

  it('P9. text pins get the same urgencyBoost as search (ISS-2867); none without urgency', async () => {
    const searchPins = jest.fn().mockResolvedValue(pinsResponse);
    const { service, searchHybrid } = build({ searchPins });

    await service.pins({
      headers,
      query: dto({ query: 'rent', urgency: 'U-1' } as any),
    });
    await service.search({
      headers,
      query: dto({ query: 'rent', urgency: 'U-1' } as any),
    });
    expect(searchPins.mock.calls[0][0].urgencyBoost).toEqual({
      code: 'U-1',
      score: 1,
    });
    expect(searchPins.mock.calls[0][0].urgencyBoost).toEqual(
      searchHybrid.mock.calls[0][0].urgencyBoost,
    );

    await service.pins({ headers, query: dto({ query: 'rent' }) });
    expect(searchPins.mock.calls[1][0]).not.toHaveProperty('urgencyBoost');
  });

  const freshPins = () => jest.fn(async () => ({ ...pinsResponse }));

  it('lets a shared cache store complete pins', async () => {
    const { service } = build({ searchPins: freshPins() });
    const res = await service.pins({ headers, query: dto({ query: 'food' }) });
    expect(isMarkedNotStorable(res)).toBe(false);
  });

  it('marks pins not storable when a fallback ran (embedding, a list)', async () => {
    const { service } = build({
      searchPins: jest.fn(async () => {
        noteDegraded();
        return { ...pinsResponse };
      }),
    });
    const res = await service.pins({ headers, query: dto({ query: 'food' }) });
    expect(isMarkedNotStorable(res)).toBe(true);
  });

  it('marks pins not storable when classify failed', async () => {
    const { service } = build({
      classify: jest.fn().mockResolvedValue(errorResult()),
      searchPins: freshPins(),
    });
    const res = await service.pins({ headers, query: dto({ query: 'food' }) });
    expect(isMarkedNotStorable(res)).toBe(true);
  });

  it('turns a missing index into a 400', async () => {
    const searchPins = jest.fn().mockRejectedValue({
      meta: { body: { error: { type: 'index_not_found_exception' } } },
    });
    const { service } = build({ searchPins });
    await expect(
      service.pins({ headers, query: dto({ query: 'x' }) }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('tenant context (hotlines, top areas)', () => {
  const emergencyScores = {
    signals: {
      needs: { status: 'ok', scores: {} },
      emergency: { status: 'ok', score: 0.99, floor_hit: true },
    },
    scores: {},
    modelVersion: 'mv-1',
    eligibility: { status: 'unknown', cause: 'missing' },
  } as ClassifyResult;

  const emergencyHotlines = async (searchConfig: unknown) => {
    const { service } = build({
      classify: jest.fn().mockResolvedValue(emergencyScores),
      searchConfig: searchConfig as SearchConfigCache,
    });
    const res = await service.search({
      headers,
      query: dto({ query: 'he is hurting me' }),
    });
    return res.clarification.questions.find((q) => q.kind === 'emergency')
      ?.hotlines;
  };

  it('uses the tenant hotlines from the search config', async () => {
    const hotlines = [{ label: 'Local line', number: '555-0100' }];
    expect(await emergencyHotlines({ hotlines })).toEqual(hotlines);
  });

  it.each([
    ['missing', {}],
    ['empty', { hotlines: [] }],
    ['malformed', { hotlines: 'nope' }],
    ['blank entries', { hotlines: [{ label: ' ', number: '' }] }],
  ])('falls back to the default hotlines when %s', async (_n, cfg) => {
    expect(await emergencyHotlines(cfg)).toEqual(DEFAULT_HOTLINES);
  });

  const startOptions = async () => {
    const { service } = build({});
    const res = await service.search({ headers, query: dto({ query: '' }) });
    const q = res.clarification.questions.find((x) => x.kind === 'start');
    return q?.options.map((o) => o.value);
  };

  it('offers the global default areas in the start question', async () => {
    // The start question lists every Tier 1 need; the default areas come first.
    expect((await startOptions())?.slice(0, 3)).toEqual(DEFAULT_TOP_AREAS);
    expect(DEFAULT_TOP_AREAS).toEqual(['N-HOU', 'N-FOD', 'N-MON']);
  });

  it('gives every tenant the same start areas', async () => {
    const other = {
      ...headers,
      'x-tenant-id': '22222222-2222-4222-8222-222222222222',
    };
    const { service } = build({});
    const opts = async (h: typeof headers) =>
      (
        await service.search({ headers: h, query: dto({ query: '' }) })
      ).clarification.questions.find((x) => x.kind === 'start')?.options;
    expect(await opts(other)).toEqual(await opts(headers));
  });
});

describe('tenantHotlines', () => {
  it('trims, drops blanks, keeps order', () => {
    expect(
      tenantHotlines({
        hotlines: [
          { label: ' A ', number: ' 1 ' },
          { label: '', number: '2' },
          { label: 'B', number: '3' },
        ],
      }),
    ).toEqual([
      { label: 'A', number: '1' },
      { label: 'B', number: '3' },
    ]);
  });
  it('keeps at most 4', () => {
    const hotlines = Array.from({ length: 6 }, (_, i) => ({
      label: `L${i}`,
      number: `${i}`,
    }));
    expect(tenantHotlines({ hotlines })).toHaveLength(4);
  });
  it.each([
    [null],
    [undefined],
    [{}],
    [{ hotlines: null }],
    [{ hotlines: 'x' }],
    [{ hotlines: [1, null, { label: 1, number: 2 }] }],
  ])('malformed %j gives []', (cfg) => {
    expect(tenantHotlines(cfg as SearchConfigCache | null | undefined)).toEqual(
      [],
    );
  });
});

describe('question rule v1 in the service', () => {
  it('runs question rule v1 and asks retrieval for the new fields', async () => {
    const search = jest.fn().mockImplementation(async () => hybridResponse(10));
    const b = build({
      classify: jest.fn().mockResolvedValue(okResult({ 'N-FOD-01': 0.5 })),
      search,
    });
    const res = await b.service.search({
      headers,
      query: dto({ query: 'food' }),
    });
    expect(res.rules_version).toBe(RULES_VERSION);
    expect(search.mock.calls[0][0].nullCountsWithoutNeedTags).toBe(true);
  });
});

describe('question contract v2 in the service', () => {
  const scores = { 'N-FOD-01': 0.5 };
  const ask = async (over: Partial<V2SearchQueryDto> = {}) => {
    const b = build({
      classify: jest.fn().mockResolvedValue(okResult(scores)),
      search: jest.fn().mockImplementation(async () => ({
        ...hybridResponse(10),
        nameClaim: { status: 'ok', org_ids: [], veto: null, pins: [] },
      })),
    });
    return b.service.search({
      headers,
      query: dto({ query: 'food', ...over }),
    });
  };
  const LEGACY_ONLY = [
    'importance',
    'priority',
    'value',
    'uncertainty',
    'reason',
    'step',
  ];

  it('placement, and the exact keys of the contract', async () => {
    const res: any = await ask();
    expect(res.clarification.questions.length).toBeGreaterThan(0);
    for (const q of res.clarification.questions) {
      expect(['popup', 'before_results', 'with_results']).toContain(
        q.placement,
      );
      expect(['emergency', 'urgency', 'need']).toContain(q.type);
      for (const k of LEGACY_ONLY) expect(q).not.toHaveProperty(k);
      for (const o of q.options) expect(o).not.toHaveProperty('score');
    }
    // This page is R5 (no hit holds the query word): the notice comes with its question.
    expect(Object.keys(res.clarification).sort()).toEqual([
      'notice',
      'phone_line',
      'questions',
      'rules_version',
    ]);
    expect(Object.keys(res.clarification.questions[0]).sort()).toEqual([
      'about',
      'allow_other',
      'kind',
      'multi_select',
      'none_of_these',
      'options',
      'placement',
      'stem',
      'type',
    ]);
  });

  const danger = (score: number, floor_hit: boolean) =>
    okResult(
      {},
      {
        signals: {
          needs: { status: 'ok', scores: {} },
          emergency: { status: 'ok', score, floor_hit },
        },
      },
    );
  const inLang = (lang: string) =>
    ({ ...headers, 'accept-language': lang }) as HeadersDto;

  it('es: danger on the keyword list is a popup with hotlines, in Spanish', async () => {
    const { service } = build({
      classify: jest.fn().mockResolvedValue(danger(0.9, true)),
    });
    const res: any = await service.search({
      headers: inLang('es'),
      query: dto({ query: 'ayuda' }),
    });
    expect(res.clarification.questions[0]).toMatchObject({
      kind: 'emergency',
      about: '',
      type: 'emergency',
      placement: 'popup',
      stem: '¿Qué tan pronto necesita ayuda?',
      none_of_these: false,
      hotlines: DEFAULT_HOTLINES,
    });
    expect(isMarkedNotStorable(res)).toBe(true);
  });

  it('no results: no need question; the phone line stays', async () => {
    const { service } = build({
      classify: jest.fn().mockResolvedValue(okResult(scores)),
      search: jest.fn().mockResolvedValue({
        ...hybridResponse(0),
        totalCounted: true,
      }),
    });
    const { clarification }: any = await service.search({
      headers,
      query: dto({ query: 'food' }),
    });
    expect(clarification.questions).toEqual([]);
    expect(clarification.phone_line).toEqual({
      label: 'Call 211',
      number: '211',
    });
  });

  it('weak match: no_match comes before the results, with the phone line', async () => {
    const { service } = build({
      search: jest.fn().mockResolvedValue({
        ...hybridResponse(5),
        judges: { keyword_top: 0.4, vector_top: 0.3 },
      }),
    });
    const res: any = await service.search({
      headers,
      query: dto({ query: 'qzxv blorp' }),
    });
    expect(res.weak_match).toBe(true);
    expect(res.clarification.questions).toEqual([
      expect.objectContaining({
        kind: 'no_match',
        about: '',
        type: 'need',
        placement: 'before_results',
        none_of_these: true,
      }),
    ]);
    expect(res.clarification.phone_line.number).toBe('211');
  });

  it('nearby from the search passes into the response', async () => {
    const { service } = build({
      search: jest.fn().mockResolvedValue({
        ...hybridResponse(5),
        nearby: 'none',
      }),
    });
    const res: any = await service.search({
      headers,
      query: dto({ query: 'food' }),
    });
    expect(res.nearby).toBe('none');
  });

  it('no nearby from the search: no nearby in the response', async () => {
    const { service } = build({
      search: jest.fn().mockResolvedValue(hybridResponse(5)),
    });
    const res: any = await service.search({
      headers,
      query: dto({ query: 'food' }),
    });
    expect(res).not.toHaveProperty('nearby');
  });

  it('weak match with no pick: no nearby', async () => {
    const { service } = build({
      search: jest.fn().mockResolvedValue({
        ...hybridResponse(5),
        judges: { keyword_top: 0.4, vector_top: 0.3 },
        nearby: 'some',
      }),
    });
    const res: any = await service.search({
      headers,
      query: dto({ query: 'qzxv blorp' }),
    });
    expect(res.weak_match).toBe(true);
    expect(res).not.toHaveProperty('nearby');
  });

  it('the trace holds what the response leaves out', async () => {
    const setAttribute = jest.fn();
    const span = { setAttribute, setAttributes: jest.fn(), end: jest.fn() };
    const spy = jest.spyOn(trace, 'getTracer').mockReturnValue({
      startActiveSpan: (_n: string, _o: object, fn: (s: object) => unknown) =>
        fn(span),
    } as any);
    const questions = () =>
      setAttribute.mock.calls.filter(([k]) => k === 'v2.questions');
    try {
      await ask();
      expect(questions()).toHaveLength(1);
      expect(questions()[0][1]).toMatch(
        /^start\|high\|[a-z_]+\|[\d.]+\|[\d.]+$/,
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('clarify=never: the danger question only, in the new shape', async () => {
    const { service } = build({
      classify: jest.fn().mockResolvedValue(danger(0.5, true)),
    });
    const res: any = await service.search({
      headers,
      query: dto({ query: 'help me', clarify: 'never' }),
    });
    expect(
      res.clarification.questions.map((q: any) => [
        questionKey(q),
        q.placement,
      ]),
    ).toEqual([['emergency', 'with_results']]);
  });
});

describe('match in the service (tenant on)', () => {
  const page = (orgs: string[]) => ({
    ...hybridResponse(10),
    search: {
      ...(hybridResponse(10) as any).search,
      hits: {
        total: orgs.length,
        hits: orgs.map((org) => ({
          _source: {
            name: 'Swim',
            organization: { name: org },
            taxonomies: [{ name: 'Recreation' }],
          },
        })),
      },
    },
  });
  const named = {
    nameClaim: { status: 'ok', org_ids: ['o1'], veto: null, pins: [] },
  };
  const ask = async (query: string, orgs: string[], extra = {}) => {
    const { service } = build({
      classify: jest.fn().mockResolvedValue(okResult({ 'N-HLT': 0.02 })),
      search: jest.fn().mockResolvedValue({ ...page(orgs), ...extra }),
    });
    const res = await service.search({
      headers,
      query: dto({ query }),
    });
    return res.clarification.questions.map(questionKey);
  };

  it('a named org: concentrated (R1), only the quiet start question; one org that only fills the page is not', async () => {
    const orgs = [
      ...Array.from({ length: 9 }, () => 'YMCA of Seattle'),
      'Other Org',
    ];
    expect(await ask('ymca', orgs, named)).toEqual(['start']);
    expect(await ask('ymca', orgs)).not.toEqual([]);
  });
  it('the words are only in org names, not in the hits: none (R5), start stays with notice', async () => {
    const orgs = Array.from({ length: 10 }, (_, i) => `City ${i} Police`);
    expect(await ask('police', orgs)).toEqual(['start']);
  });
  it('R5 sets the notice and the phone line; R1 sets neither', async () => {
    const run = async (query: string, orgs: string[], extra = {}) => {
      const { service } = build({
        classify: jest.fn().mockResolvedValue(okResult({ 'N-HLT': 0.02 })),
        search: jest.fn().mockResolvedValue({ ...page(orgs), ...extra }),
      });
      return (await service.search({ headers, query: dto({ query }) }))
        .clarification;
    };
    const r5 = await run(
      'police',
      Array.from({ length: 10 }, (_, i) => `City ${i} Police`),
    );
    expect(r5.notice?.kind).toBe('may_not_match');
    expect(r5.phone_line).toEqual({ label: 'Call 211', number: '211' });
    const r1 = await run(
      'ymca',
      Array.from({ length: 10 }, () => 'YMCA'),
      named,
    );
    expect('notice' in r1).toBe(false);
    expect('phone_line' in r1).toBe(false);
  });
  it('topTexts reads the text (name, description, summary, taxonomy names) and caps at 20', () => {
    const hits = Array.from({ length: 25 }, (_, i) => ({
      _source: {
        name: `N${i}`,
        description: 'D',
        summary: 'S',
        organization: 'Org',
        taxonomies: [{ name: 'Tx' }],
      },
    }));
    const out = topTexts({ search: { hits: { hits } } });
    expect(out).toHaveLength(20);
    expect(out[0]).toBe('N0 D S Tx');
  });
});

// Lucas 2026-11-20: full v2 features only for en and es. Other locales get no
// need questions, no need guesses, and the danger question only on a keyword-floor hit.
describe('V2SearchService limited locales (full v2 only for en and es)', () => {
  const strong = { 'N-FOD': 0.9, 'N-FOD-01': 0.95, 'N-HOU': 0.3 };
  const classified = (floorHit: boolean, score = 0.5): ClassifyResult =>
    okResult(strong, {
      signals: {
        needs: { status: 'ok', scores: strong },
        urgency: { level: 'U-1', score: 0.85 },
        emergency: { status: 'ok', score, floor_hit: floorHit },
      },
    });
  const inLang = (lang: string) =>
    ({ ...headers, 'accept-language': lang }) as HeadersDto;
  const ids = (res: {
    clarification: { questions: { kind: string; about: string }[] };
  }) => res.clarification.questions.map(questionKey);

  it('ko "I need food": no danger question, no needs, no need chips', async () => {
    const { service, classify } = build({
      classify: jest.fn().mockResolvedValue(classified(false, 0.9)),
    });
    const res = await service.search({
      headers: inLang('ko'),
      query: dto({ query: '음식이 필요해요' }),
    });
    expect(classify.mock.calls[0][2]).toBe('off');
    expect(res.intent.needs).toEqual([]);
    expect(res.clarification.questions).toEqual([]);
  });

  it('ko with a failed emergency check: the answer is not storable (same as en)', async () => {
    const { service } = build({
      classify: jest.fn().mockResolvedValue(errorResult()),
    });
    const res = await service.search({
      headers: inLang('ko'),
      query: dto({ query: '죽고 싶어요' }),
    });
    expect(isMarkedNotStorable(res)).toBe(true);
  });

  // The seam: the list (`run`) and the map pins (`pins`) both go through
  // `classifyAndDecide`, so the limited-locale rule cannot differ between them.
  it.each(['ko', 'ru', 'vi', 'am', 'zh-hans'])(
    '%s: pins classify with AI off and get no need boost, like the list',
    async (lang) => {
      const searchPins = jest.fn().mockResolvedValue({
        total: 0,
        truncated: false,
        pins: [],
      });
      const { service, classify, searchHybrid } = build({
        classify: jest.fn().mockResolvedValue(classified(false, 0.9)),
        searchPins,
      });
      await service.pins({
        headers: inLang(lang),
        query: dto({ query: 'food' }),
      });
      await service.search({
        headers: inLang(lang),
        query: dto({ query: 'food' }),
      });
      expect(classify.mock.calls.map((c) => c[2])).toEqual(['off', 'off']);
      expect(searchPins.mock.calls[0][0].needScores ?? []).toEqual([]);
      expect(searchHybrid.mock.calls[0][0].needScores ?? []).toEqual([]);
    },
  );

  it.each(['en', 'es'])(
    '%s: pins and the list get the same need boost',
    async (lang) => {
      const searchPins = jest.fn().mockResolvedValue({
        total: 0,
        truncated: false,
        pins: [],
      });
      const { service, searchHybrid } = build({
        classify: jest.fn().mockResolvedValue(classified(false, 0.001)),
        searchPins,
      });
      await service.pins({
        headers: inLang(lang),
        query: dto({ query: 'food' }),
      });
      await service.search({
        headers: inLang(lang),
        query: dto({ query: 'food' }),
      });
      const pinScores = searchPins.mock.calls[0][0].needScores;
      expect(pinScores.length).toBeGreaterThan(0);
      expect(pinScores).toEqual(searchHybrid.mock.calls[0][0].needScores);
    },
  );

  it('es keeps needs and questions', async () => {
    const { service } = build({
      classify: jest.fn().mockResolvedValue(classified(false, 0.001)),
    });
    const res = await service.search({
      headers: inLang('es'),
      query: dto({ query: 'necesito comida' }),
    });
    expect(res.intent.needs.some((n) => n.source === 'inferred')).toBe(true);
    expect(ids(res).length).toBeGreaterThan(0);
  });

  it('ko crisis phrase on the floor list: the danger question, in Korean, with hotlines', async () => {
    const { service } = build({
      classify: jest.fn().mockResolvedValue(classified(true, 0.5)),
    });
    const res = await service.search({
      headers: inLang('ko'),
      query: dto({ query: '죽고 싶어요' }),
    });
    expect(ids(res)).toEqual(['emergency']);
    const q = res.clarification.questions[0];
    expect(q.stem).toBe('얼마나 빨리 도움이 필요하신가요?');
    expect(q.hotlines.map((h) => h.number)).toEqual(['988', '911']);
    expect(res.intent.needs).toEqual([]);
  });

  it('a limited locale with a high model score but no floor hit: no danger question', async () => {
    const { service } = build({
      classify: jest.fn().mockResolvedValue(classified(false, 0.99)),
    });
    const res = await service.search({
      headers: inLang('vi'),
      query: dto({ query: 'tôi cần nhà ở' }),
    });
    expect(ids(res)).toEqual([]);
  });

  it('caller U-0 still gets the hotlines in a limited locale', async () => {
    const { service } = build({
      classify: jest.fn().mockResolvedValue(classified(false, 0.1)),
    });
    const res = await service.search({
      headers: inLang('ru'),
      query: dto({ query: 'x', urgency: 'U-0' }),
    });
    expect(ids(res)).toEqual(['emergency']);
    expect(res.clarification.questions[0].hotlines.length).toBe(2);
  });
});

describe('V2SearchService urgency boost (ISS-2867)', () => {
  const withUrgency = (level: string, score: number) =>
    okResult({}, {
      signals: {
        needs: { status: 'ok', scores: {} },
        urgency: { level, score },
        emergency: { status: 'ok', score: 0.001, floor_hit: false },
      },
    } as Partial<ClassifyResult>);
  const boostOf = async (
    classifyResult: ClassifyResult,
    urgency?: string,
  ): Promise<unknown> => {
    const { service, searchHybrid } = build({
      classify: jest.fn().mockResolvedValue(classifyResult),
    });
    await service.search({
      headers,
      query: dto({ query: 'rent', ...(urgency && { urgency }) } as any),
    });
    return searchHybrid.mock.calls[0][0].urgencyBoost;
  };

  it('caller urgency U-1 sends { code U-1, score 1 }', async () => {
    expect(await boostOf(okResult({}), 'U-1')).toEqual({
      code: 'U-1',
      score: 1,
    });
  });

  it('caller U-0 sends no urgencyBoost', async () => {
    expect(await boostOf(okResult({}), 'U-0')).toBeUndefined();
  });

  it('caller U-X with no model urgency sends no urgencyBoost', async () => {
    expect(await boostOf(okResult({}), 'U-X')).toBeUndefined();
  });

  it('inferred urgency at state use sends the model score', async () => {
    expect(await boostOf(withUrgency('U-2', 0.95))).toEqual({
      code: 'U-2',
      score: 0.95,
    });
  });

  it.each([[0.85], [0.5]])(
    'model urgency at state ask or drop (score %p) sends no urgencyBoost',
    async (score) => {
      expect(await boostOf(withUrgency('U-2', score))).toBeUndefined();
    },
  );

  it('needs model failed sends no urgencyBoost', async () => {
    expect(await boostOf(errorResult())).toBeUndefined();
  });

  it('the hybrid call has no urgencyBoost key when there is none', async () => {
    const { service, searchHybrid } = build({});
    await service.search({ headers, query: dto({ query: 'rent' }) });
    expect(searchHybrid.mock.calls[0][0]).not.toHaveProperty('urgencyBoost');
  });
});

describe('V2SearchService name match (question rule v1)', () => {
  const orgHit = (id: string, name: string, text = 'service') => ({
    _source: { name: text, organization: { id, name } },
  });
  const hits = [orgHit('o1', 'Other One'), orgHit('o2', 'Other Two')];
  const page = (extra: Record<string, unknown> = {}) =>
    ({
      search: {
        took: 1,
        timed_out: false,
        _shards: {},
        hits: { total: hits.length, hits },
      },
      facets: [],
      ...extra,
    }) as unknown as SearchResponse;
  const claim = (over: Record<string, unknown> = {}) => ({
    status: 'ok',
    org_ids: ['o1'],
    veto: null,
    pins: ['s1'],
    ...over,
  });
  const ask = async (
    over: {
      query?: string;
      claim?: unknown;
      sort?: string;
    } = {},
  ) => {
    const b = build({
      search: jest
        .fn()
        .mockResolvedValue(
          page('claim' in over ? { nameClaim: over.claim } : {}),
        ),
    });
    const res = await b.service.search({
      headers,
      query: dto({
        query: over.query ?? 'compass housing',
        ...(over.sort && { sort: over.sort as never }),
      }),
    });
    return { res, ...b };
  };
  const call = (m: jest.Mock) => m.mock.calls[0][0];
  const asked = (r: {
    res: { clarification: { questions: { placement?: string }[] } };
  }) =>
    r.res.clarification.questions.filter(
      (q) => q.placement === 'before_results',
    ).length;

  it('the early start and the search get the same content words', async () => {
    const { searchHybrid, startEarlyRetrieval } = await ask({
      query: 'the compass housing',
    });
    expect(call(searchHybrid).nameWords).toEqual(['compass', 'housing']);
    expect(call(startEarlyRetrieval).nameWords).toEqual(
      call(searchHybrid).nameWords,
    );
  });

  it.each([
    ['no text', { query: '' }],
    ['one letter', { query: 'a' }],
    ['request words only', { query: 'i need help' }],
    ['a ZIP', { query: '98101' }],
  ])('%s: no name words', async (_n, over) => {
    const { searchHybrid } = await ask(over);
    expect(call(searchHybrid)).not.toHaveProperty('nameWords');
  });

  it('a named org: no blocking question, stored; the claim never reaches the response', async () => {
    const r = await ask({ claim: claim() });
    expect(asked(r)).toBe(0);
    expect(isMarkedNotStorable(r.res)).toBe(false);
    expect(JSON.stringify(r.res)).not.toContain('nameClaim');
  });

  it.each([
    ['a claim', {}, 'Compass Housing'],
    ['the filter is on already', { organization_name: 'Compass' }, undefined],
  ])('the named organization, %s', async (_n, extra, words) => {
    const b = build({
      search: jest.fn().mockResolvedValue(
        page({
          nameClaim: claim({
            named: {
              typed: ['compass', 'housing'],
              words: ['compass', 'housing'],
              names: ['Compass Housing Alliance'],
            },
          }),
        }),
      ),
    });
    const res = await b.service.search({
      headers,
      query: dto({ query: 'the Compass Housing', ...extra } as never),
    });
    expect(
      (res as { named_organization?: { words: string } }).named_organization
        ?.words,
    ).toBe(words);
    expect(b.searchHybrid).toHaveBeenCalledTimes(1);
  });

  it.each(['relevance', 'distance', 'name'])(
    'sort=%s: a named org in the radius blocks nothing, one outside it runs the grid',
    async (sort) => {
      expect(asked(await ask({ sort, claim: claim() }))).toBe(0);
      // Outside the radius the keyword list has no hit of it: no claim.
      const out = await ask({ sort, claim: claim({ org_ids: [], pins: [] }) });
      expect(asked(out)).toBeGreaterThan(0);
      expect(isMarkedNotStorable(out.res)).toBe(false);
    },
  );

  it.each(['topic', 'generic'])(
    'a claim dropped as %s: the grid asks',
    async (veto) => {
      const r = await ask({ claim: claim({ org_ids: [], pins: [], veto }) });
      expect(asked(r)).toBeGreaterThan(0);
      expect(isMarkedNotStorable(r.res)).toBe(false);
    },
  );

  it('a failed claim, or none with name words: the grid asks, not stored', async () => {
    const failed = claim({ status: 'failed', org_ids: [], pins: [] });
    for (const over of [{ claim: failed }, {}]) {
      const r = await ask(over);
      expect(asked(r)).toBeGreaterThan(0);
      expect(isMarkedNotStorable(r.res)).toBe(true);
    }
  });

  it('the map pins get the same name words as the list', async () => {
    const b = build({});
    const query = dto({ query: 'the compass housing' });
    await b.service.pins({ headers, query });
    await b.service.search({ headers, query });
    expect(call(b.searchPins).nameWords).toEqual(['compass', 'housing']);
    expect(call(b.searchHybrid).nameWords).toEqual(['compass', 'housing']);
  });

  it('the words held are read on the first relevance page only; a name holds on every page', async () => {
    const none = claim({ org_ids: [], pins: [] });
    const at = async (
      extra: Record<string, unknown>,
      c: unknown,
      lang = 'en',
    ) => {
      const b = build({
        search: jest.fn().mockResolvedValue(page({ nameClaim: c })),
      });
      const res = await b.service.search({
        headers: { ...headers, 'accept-language': lang } as never,
        query: dto({ query: 'zebra', ...extra } as never),
      });
      return res.clarification;
    };
    expect((await at({}, none)).notice?.kind).toBe('may_not_match');
    expect((await at({ page: 2 }, none)).notice).toBeUndefined();
    expect((await at({ sort: 'distance' }, none)).notice).toBeUndefined();
    expect(
      (await at({ page: 9 }, claim())).questions.map((q) => q.placement),
    ).toEqual(['with_results']);
    for (const lang of ['ru', 'ko'])
      expect((await at({}, none, lang)).notice).toBeUndefined();
  });

  it('no name words and no claim: stored (nothing failed)', async () => {
    const r = await ask({ query: 'i need help' });
    expect(isMarkedNotStorable(r.res)).toBe(false);
  });

  it('a pick after a weak match: its own results, so the follow-up question stays and no phone line', async () => {
    const search = jest.fn().mockResolvedValueOnce(
      page({
        needCounts: { 'N-HOU-01': 1 },
        judges: { keyword_top: 0.4, vector_top: 0.3 },
        nameClaim: claim({ org_ids: [], pins: [] }),
      }),
    );
    const b = build({
      classify: jest.fn().mockResolvedValue(okResult({ 'N-FOD': 0.1 })),
      search,
    });
    const res = await b.service.search({
      headers,
      query: dto({ query: 'blorptastic zzz', needs: ['N-HOU'] } as never),
    });
    expect(search).toHaveBeenCalledTimes(1);
    expect(res.clarification.questions.map(questionKey)).toContain(
      'area:N-HOU',
    );
    expect(res.clarification.phone_line).toBeUndefined();
  });

  it.each([
    ['es', false],
    ['en', true],
  ])(
    'weak match, no pick, %s: the no_match options carry an English description: %p',
    async (lang, english) => {
      const search = jest
        .fn()
        .mockResolvedValueOnce(
          page({
            judges: { keyword_top: 0.4, vector_top: 0.3 },
            nameClaim: claim({ org_ids: [], pins: [] }),
          }),
        )
        .mockResolvedValueOnce(
          page({ needCounts: { 'N-HOU': 10, 'N-FOD': 10 } }),
        );
      const b = build({
        classify: jest.fn().mockResolvedValue(okResult({ 'N-FOD': 0.1 })),
        search,
      });
      const res = await b.service.search({
        headers: { ...headers, 'accept-language': lang } as never,
        query: dto({ query: 'blorptastic zzz' }),
      });
      expect(res.weak_match).toBe(true);
      const options = res.clarification.questions.flatMap((q) =>
        q.options.filter((o) => o.parameter === 'needs' && o.value !== 'N-X'),
      );
      expect(options.length).toBeGreaterThan(0);
      expect(options.some((o) => 'description' in o)).toBe(english);
    },
  );

  it.each([
    ['a failed claim', { nameClaim: claim({ status: 'failed', org_ids: [] }) }],
    ['no claim', {}],
    ['an ok claim', { nameClaim: claim({ org_ids: [], pins: [] }) }],
  ])('a pick after a weak match with %s', async (name, extra) => {
    const b = build({
      classify: jest.fn().mockResolvedValue(okResult({ 'N-FOD': 0.1 })),
      search: jest
        .fn()
        .mockResolvedValueOnce(
          page({ judges: { keyword_top: 0.4, vector_top: 0.3 }, ...extra }),
        ),
    });
    const res = await b.service.search({
      headers,
      query: dto({ query: 'blorptastic zzz', needs: ['N-HOU'] } as never),
    });
    expect(b.searchHybrid).toHaveBeenCalledTimes(1);
    // Never cache a degraded result.
    expect(isMarkedNotStorable(res)).toBe(name !== 'an ok claim');
  });

  it.each([
    ['timed out', { timed_out: true }, true],
    ['a failed shard', { _shards: { failed: 1 } }, true],
    ['complete', { _shards: { failed: 0 } }, false],
  ])(
    'the page the question reads: %s; stored only when complete',
    async (_n, over, notStored) => {
      {
        const base = page({ nameClaim: claim() });
        const search = { ...base.search, ...over };
        const b = build({
          search: jest.fn().mockResolvedValue({ ...base, search }),
        });
        const res = await b.service.search({
          headers,
          query: dto({ query: 'compass housing' }),
        });
        expect(isMarkedNotStorable(res)).toBe(notStored);
        expect('partial' in res).toBe(notStored);
      }
    },
  );

  it('an unreadable total sets partial, so the answer carries the notice', async () => {
    const r = page({ nameClaim: claim(), totalCounted: false });
    const b = build({ search: jest.fn().mockResolvedValue(r) });
    const res = await b.service.search({
      headers,
      query: dto({ query: 'compass housing' }),
    });
    expect((res as { partial?: true }).partial).toBe(true);
  });

  it('an unreadable total (%s): not stored', async () => {
    const r = page({ nameClaim: claim(), totalCounted: false });
    const b = build({ search: jest.fn().mockResolvedValue(r) });
    const res = await b.service.search({
      headers,
      query: dto({ query: 'compass housing' }),
    });
    expect(isMarkedNotStorable(res)).toBe(true);
  });

  it('a failed count read (%s): not stored; never in the response', async () => {
    const b = build({
      search: jest
        .fn()
        .mockResolvedValue(
          page({ nameClaim: claim(), needCountsFailed: true }),
        ),
    });
    const res = await b.service.search({
      headers,
      query: dto({ query: 'compass housing' }),
    });
    expect(isMarkedNotStorable(res)).toBe(true);
    expect(res).not.toHaveProperty('needCountsFailed');
  });

  it.each([
    ['counts', undefined, 'page'],
    ['counts', undefined, 'count'],
  ])(
    'weak match, second call for the %s (needs %p), %s read cut short: not stored',
    async (_n, needs, cut) => {
      const ok = page({ needCounts: { 'N-HOU': 10, 'N-HOU-01': 1 } });
      const second =
        cut === 'page'
          ? { ...ok, search: { ...ok.search, timed_out: true } }
          : { ...ok, needCountsFailed: true };
      const stored = async (r: unknown) => {
        const b = build({
          classify: jest.fn().mockResolvedValue(okResult({ 'N-FOD': 0.1 })),
          search: jest
            .fn()
            .mockResolvedValueOnce(
              page({
                judges: { keyword_top: 0.4, vector_top: 0.3 },
                nameClaim: claim({ org_ids: [], pins: [] }),
              }),
            )
            .mockResolvedValueOnce(r),
        });
        const res = await b.service.search({
          headers,
          query: dto({
            query: 'blorptastic zzz',
            ...(needs && { needs }),
          } as never),
        });
        expect(b.searchHybrid).toHaveBeenCalledTimes(2);
        expect(res).not.toHaveProperty('needCountsFailed');
        return !isMarkedNotStorable(res);
      };
      expect(await stored(ok)).toBe(true);
      expect(await stored(second)).toBe(false);
    },
  );

  it.each([
    ['en', 'necesito ayuda'],
    ['es', 'necesito ayuda por favor'],
    ['es', 'busco asistencia'],
  ])(
    '%s: %p is request words only, so no name lookup and a stored answer',
    async (lang, query) => {
      const b = build({});
      const res = await b.service.search({
        headers: { ...headers, 'accept-language': lang } as never,
        query: dto({ query }),
      });
      expect(call(b.searchHybrid)).not.toHaveProperty('nameWords');
      expect(isMarkedNotStorable(res)).toBe(false);
    },
  );

  it('the text-free second call (weak match) gets no name words', async () => {
    const search = jest
      .fn()
      .mockResolvedValueOnce(
        page({
          judges: { keyword_top: 0.4, vector_top: 0.3 },
          nameClaim: claim({ org_ids: [], pins: [] }),
        }),
      )
      .mockResolvedValueOnce(page({ needCounts: { 'N-HOU': 10 } }));
    const b = build({
      classify: jest.fn().mockResolvedValue(okResult({ 'N-FOD': 0.1 })),
      search,
    });
    await b.service.search({
      headers,
      query: dto({ query: 'blorptastic zzz' }),
    });
    expect(search).toHaveBeenCalledTimes(2);
    expect(search.mock.calls[0][0]).toHaveProperty('nameWords');
    expect(search.mock.calls[1][0]).not.toHaveProperty('nameWords');
  });
});

describe('V2SearchService crisis pins (ISS-2890)', () => {
  const withEmergency = (score: number) =>
    okResult(
      {},
      {
        signals: {
          needs: { status: 'ok', scores: {} },
          emergency: { status: 'ok', score, floor_hit: false },
        },
      },
    );
  const judged = (extra: Record<string, unknown> = {}) =>
    ({
      ...hybridResponse(),
      judges: { keyword_top: 0.4, vector_top: 0.3 },
      ...extra,
    }) as unknown as SearchResponse;
  const run = (
    classifyResult: ClassifyResult,
    over: Partial<V2SearchQueryDto> = {},
    search?: jest.Mock,
  ) => {
    const built = build({
      classify: jest.fn().mockResolvedValue(classifyResult),
      search,
    });
    return {
      ...built,
      result: built.service.search({
        headers,
        query: dto({ query: 'i dont want to be here anymore', ...over }),
      }),
    };
  };

  it('popup band: searchHybrid gets crisisPins count 3 preferring self-harm', async () => {
    const { searchHybrid, result } = run(withEmergency(0.9));
    await result;
    expect(searchHybrid.mock.calls[0][0].crisisPins).toEqual({
      count: 3,
      more: 7,
      pool: CRISIS_POOL,
    });
  });

  describe('no place: crisis pins serve the tenant state (Lucas 12-11)', () => {
    const places = (states: string[]) =>
      jest.fn().mockResolvedValue({ states, cityDocs: new Map() });
    const stateCall = (
      over: Record<string, unknown>,
      tenantPlaces: jest.Mock,
    ) => {
      const built = build({
        classify: jest.fn().mockResolvedValue(withEmergency(0.9)),
        typedTown: {
          resolve: jest.fn().mockResolvedValue({ kind: 'none' }),
          tenantPlaces,
        },
      });
      return {
        ...built,
        result: built.service.search({
          headers,
          query: dto({ query: 'suicide hotline New York', ...over }),
        }),
      };
    };

    it('hands the tenant state outline to the crisis pins when no coords, region or town', async () => {
      const { searchHybrid, result } = stateCall({}, places(['NY']));
      await result;
      expect(searchHybrid.mock.calls[0][0].crisisPins.stateArea).toEqual({
        regionIds: ['state:NY'],
        distance: 0,
        radiusMatch: 'located',
        unlocated: 'virtual',
      });
    });

    it('lists every tenant state', async () => {
      const { searchHybrid, result } = stateCall({}, places(['NY', 'NJ']));
      await result;
      expect(
        searchHybrid.mock.calls[0][0].crisisPins.stateArea.regionIds,
      ).toEqual(['state:NY', 'state:NJ']);
    });

    it('adds no state area when the search has coords', async () => {
      const tenantPlaces = places(['NY']);
      const { searchHybrid, result } = stateCall(
        { coords: [-73.99, 40.73] },
        tenantPlaces,
      );
      await result;
      expect(searchHybrid.mock.calls[0][0].crisisPins).not.toHaveProperty(
        'stateArea',
      );
      expect(tenantPlaces).not.toHaveBeenCalled();
    });

    it('adds no state area when the search has a region', async () => {
      const { searchHybrid, result } = stateCall(
        { region: ['county:36061'] },
        places(['NY']),
      );
      await result;
      expect(searchHybrid.mock.calls[0][0].crisisPins).not.toHaveProperty(
        'stateArea',
      );
    });

    it('adds no state area to a search without crisis pins', async () => {
      const tenantPlaces = places(['NY']);
      const built = build({
        typedTown: {
          resolve: jest.fn().mockResolvedValue({ kind: 'none' }),
          tenantPlaces,
        },
      });
      await built.service.search({
        headers,
        query: dto({ query: 'food' }),
      });
      expect(tenantPlaces).not.toHaveBeenCalled();
    });

    it('no states: no state area and no degraded mark', async () => {
      const { searchHybrid, result } = stateCall({}, places([]));
      await result;
      expect(searchHybrid.mock.calls[0][0].crisisPins).not.toHaveProperty(
        'stateArea',
      );
    });

    it('a failing state read runs the crisis search without the state area and marks it degraded', async () => {
      const built = build({
        classify: jest.fn().mockResolvedValue(withEmergency(0.9)),
        typedTown: {
          resolve: jest.fn().mockResolvedValue({ kind: 'none' }),
          tenantPlaces: jest.fn().mockRejectedValue(new Error('es down')),
        },
      });
      const res = await built.service.search({
        headers,
        query: dto({ query: 'suicide hotline New York' }),
      });
      const options = built.searchHybrid.mock.calls[0][0];
      expect(options.crisisPins).not.toHaveProperty('stateArea');
      expect(options.crisisPins.count).toBe(3);
      expect(isMarkedNotStorable(res)).toBe(true);
    });
  });

  it('soft band: no crisisPins', async () => {
    const { searchHybrid, result } = run(withEmergency(0.3));
    await result;
    expect(searchHybrid.mock.calls[0][0]).not.toHaveProperty('crisisPins');
  });

  describe('soft band and a text that finds nothing', () => {
    const crisisHit = {
      _id: 'line',
      _score: null,
      crisis_pin: true,
      _source: { name: 'Lifeline' },
    };
    const crisisAnswer = () => {
      const base = judged({ crisisPinned: ['line'], groupedBy: 'service' });
      return {
        ...base,
        search: {
          ...base.search,
          hits: {
            total: { value: 1, relation: 'eq' },
            max_score: null,
            hits: [crisisHit],
          },
        },
      };
    };
    const weakJudges = { keyword_top: 0.4, vector_top: 0.3 };
    const answering = (judges = weakJudges) =>
      jest.fn((call: { crisisPins?: { only?: true } }) =>
        Promise.resolve(
          call.crisisPins?.only ? crisisAnswer() : judged({ judges }),
        ),
      );
    const crisisCallsOf = (search: jest.Mock) =>
      search.mock.calls.filter(([call]) => call.crisisPins);

    it.each([['auto'], ['never'], ['step']])(
      'clarify=%s: the danger question stands beside the crisis services',
      async (clarify) => {
        const search = answering();
        const { result } = run(
          withEmergency(0.3),
          { clarify } as never,
          search,
        );
        const res = await result;
        expect(res.clarification.questions[0].kind).toBe('emergency');
        expect(res.weak_match).toBe(true);
        expect(res.search.hits.hits).toEqual([crisisHit]);
        expect(res.search.hits.total).toEqual({ value: 1, relation: 'eq' });
        expect(res.grouped_by).toBe('service');
        expect(crisisCallsOf(search)).toHaveLength(1);
        const [[call]] = crisisCallsOf(search);
        expect(call.crisisPins).toEqual({
          count: 3,
          pool: CRISIS_POOL,
          only: true,
        });
        expect(call.list).toBe('best');
      },
    );

    it.each([
      ['a text that finds services', withEmergency(0.3), {}, 100],
      ['no danger sign', withEmergency(0), {}, 0.4],
      ['crisis=no', withEmergency(0.3), { crisis: 'no' }, 0.4],
      ['an answered urgency', withEmergency(0.3), { urgency: 'U-3' }, 0.4],
      ['a picked need', withEmergency(0.3), { needs: ['N-FOD'] }, 0.4],
    ])('%s: no crisis search', async (_name, classified, over, keyword_top) => {
      const search = answering({ keyword_top, vector_top: 0.3 });
      await run(classified, over as never, search).result;
      expect(crisisCallsOf(search)).toHaveLength(0);
    });

    it('a failed crisis search keeps the danger question and an empty list', async () => {
      const search = jest.fn((call: { crisisPins?: unknown }) =>
        call.crisisPins
          ? Promise.reject(new Error('down'))
          : Promise.resolve(judged()),
      );
      const res = await run(withEmergency(0.3), {}, search as never).result;
      expect(res.clarification.questions[0].kind).toBe('emergency');
      expect(res.search.hits.hits).toEqual([]);
    });

    it.each([
      ['its pins', { pins: [{ id: 'line' }] }, [{ id: 'line' }]],
      ['no pins field when their read failed', {}, undefined],
    ])('include_pins=true: %s', async (_name, crisis, expected) => {
      const search = jest.fn((call: { crisisPins?: unknown }) =>
        Promise.resolve(
          call.crisisPins
            ? { ...crisisAnswer(), ...crisis }
            : judged({ pins: [{ id: 'weak' }] }),
        ),
      );
      const res = await run(
        withEmergency(0.3),
        { include_pins: 'true' } as never,
        search as never,
      ).result;
      expect(res.pins).toEqual(expected);
    });

    it('the pins get the same crisis services', async () => {
      const { service, searchPins } = run(withEmergency(0.3));
      await service.pins({
        headers,
        query: dto({ query: 'i dont want to be here anymore' }),
      });
      const [[call]] = searchPins.mock.calls;
      expect(call.crisisPinsWhenEmpty).toEqual({
        count: 3,
        pool: CRISIS_POOL,
        only: true,
      });
      expect(call).not.toHaveProperty('crisisPins');
    });
  });

  it('caller urgency U-0: crisisPins', async () => {
    const { searchHybrid, result } = run(okResult({}), { urgency: 'U-0' });
    await result;
    expect(searchHybrid.mock.calls[0][0].crisisPins).toEqual({
      count: 3,
      more: 7,
      pool: CRISIS_POOL,
    });
  });

  it('crisis_more reaches the caller as crisis_more, never as crisisMore', async () => {
    const more = [{ _id: 'm1', _source: {} }];
    const search = jest
      .fn()
      .mockResolvedValue(judged({ crisisPinned: ['x1'], crisisMore: more }));
    const { result } = run(withEmergency(0.9), {}, search);
    const res = (await result) as any;
    expect(res.crisis_more).toEqual(more);
    expect(JSON.stringify(res)).not.toContain('crisisMore');
  });

  it('a search with no extra crisis lines has no crisis_more key', async () => {
    const search = jest
      .fn()
      .mockResolvedValue(judged({ crisisPinned: ['x1'] }));
    const { result } = run(withEmergency(0.9), {}, search);
    expect(Object.keys(await result)).not.toContain('crisis_more');
  });

  it('crisis=yes: crisisPins and the hotline question, like urgency U-0', async () => {
    const { searchHybrid, result } = run(okResult({}), { crisis: 'yes' });
    const res: any = await result;
    expect(searchHybrid.mock.calls[0][0].crisisPins).toEqual({
      count: 3,
      more: 7,
      pool: CRISIS_POOL,
    });
    expect(res.clarification.questions[0].kind).toBe('emergency');
  });

  it('crisis=no: no pins and no danger question', async () => {
    for (const crisis of ['no'] as const) {
      const { searchHybrid, result } = run(withEmergency(0.3), { crisis });
      const res: any = await result;
      expect(searchHybrid.mock.calls[0][0]).not.toHaveProperty('crisisPins');
      const ids = (res.clarification?.questions ?? []).map(questionKey);
      expect(ids).not.toContain('emergency');
    }
  });

  it('crisis=unanswered: the card is not sent again and the pins stay on a popup band', async () => {
    const { searchHybrid, result } = run(withEmergency(0.9), {
      crisis: 'unanswered',
    });
    const res: any = await result;
    const ids = (res.clarification?.questions ?? []).map(questionKey);
    expect(ids).not.toContain('emergency');
    expect(searchHybrid.mock.calls[0][0].crisisPins).toBeDefined();
  });

  it('the response body never holds crisisPinned', async () => {
    const search = jest
      .fn()
      .mockResolvedValue(judged({ crisisPinned: ['x1', 'x2'] }));
    const { result } = run(withEmergency(0.9), {}, search);
    const res = await result;
    expect(JSON.stringify(res)).not.toContain('crisisPinned');
  });

  it('a pinned hit reaches the caller with crisis_pin: true and a normal hit has no such key', async () => {
    const base = judged({ crisisPinned: ['p1'] });
    const search = jest.fn().mockResolvedValue({
      ...base,
      search: {
        ...base.search,
        hits: {
          ...base.search.hits,
          hits: [
            { _id: 'p1', crisis_pin: true, _source: { name: 'Lifeline' } },
            { _id: 'n1', _source: { name: 'Pantry' } },
          ],
        },
      },
    });
    const { result } = run(withEmergency(0.9), {}, search);
    const res = await result;
    const [pinned, normal] = res.search.hits.hits as unknown as Record<
      string,
      unknown
    >[];
    expect(pinned.crisis_pin).toBe(true);
    expect('crisis_pin' in normal).toBe(false);
    expect(JSON.stringify(res)).not.toContain('crisisPinned');
  });

  it('a failed crisis read makes the answer not storable and never reaches the body', async () => {
    const search = jest
      .fn()
      .mockResolvedValue(judged({ crisisPinsFailed: true }));
    const { result } = run(okResult({ 'N-FOD': 0.99 }), {}, search);
    const res = await result;
    expect(isMarkedNotStorable(res)).toBe(true);
    expect(JSON.stringify(res)).not.toContain('crisisPinsFailed');
  });

  it('weak match with crisis pins applied: the results are not emptied', async () => {
    const search = jest
      .fn()
      .mockResolvedValue(judged({ crisisPinned: ['x1', 'x2'] }));
    const { result } = run(okResult({ 'N-FOD': 0.1 }), {}, search);
    const res = await result;
    expect(search).toHaveBeenCalledTimes(1);
    expect(res.search.hits.hits).toHaveLength(1);
    expect(res.weak_match).not.toBe(true);
  });

  it('popup band with no pins read and a weak-looking answer is not a weak match: one search, nothing emptied', async () => {
    const search = jest.fn().mockResolvedValue(judged());
    const { result } = run(
      okResult(
        { 'N-FOD': 0.1 },
        {
          signals: {
            needs: { status: 'ok', scores: { 'N-FOD': 0.1 } },
            emergency: { status: 'ok', score: 0.9, floor_hit: false },
          },
        },
      ),
      {},
      search,
    );
    const res = await result;
    expect(search).toHaveBeenCalledTimes(1);
    expect(res.weak_match).not.toBe(true);
    expect(res.search.hits.hits).toHaveLength(1);
  });

  it('caller urgency U-0 with a weak-looking answer is not a weak match', async () => {
    const search = jest.fn().mockResolvedValue(judged());
    const { result } = run(
      okResult({ 'N-FOD': 0.1 }),
      { urgency: 'U-0' },
      search,
    );
    const res = await result;
    expect(search).toHaveBeenCalledTimes(1);
    expect(res.weak_match).not.toBe(true);
  });

  it('weak match without crisis pins: no results', async () => {
    const search = jest
      .fn()
      .mockResolvedValueOnce(judged())
      .mockResolvedValueOnce(hybridResponse(0));
    const { result } = run(okResult({ 'N-FOD': 0.1 }), {}, search);
    const res = await result;
    expect(res.weak_match).toBe(true);
    expect(res.search.hits.hits).toEqual([]);
  });
});

describe('V2SearchService finished-answer cache', () => {
  const memoryCache = () => {
    const store = new Map<string, string>();
    const recordCacheAccess = jest.fn();
    const answerCache = new V2AnswerCache(
      {
        getMany: async (keys: string[]) =>
          keys.map((k) =>
            store.has(k) ? JSON.parse(store.get(k)!) : undefined,
          ),
        setMany: async (entries: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(entries)) {
            store.set(k, JSON.stringify(v));
          }
        },
      } as unknown as RequestCacheService,
      { recordCacheAccess } as unknown as MetricsService,
    );
    return { store, answerCache, recordCacheAccess };
  };

  const food = () => dto({ query: 'food', page: 1, limit: 25 });

  const completePage = () => ({
    ...hybridResponse(),
    nameClaim: { status: 'ok', org_ids: [], veto: null, pins: [] },
  });
  const cacheable = (opts: Parameters<typeof build>[0] = {}) =>
    build({ search: jest.fn(async () => completePage()), ...opts });

  const searchTwice = async (
    opts: Parameters<typeof build>[0] = {},
    query: () => V2SearchQueryDto = food,
    requestHeaders: HeadersDto = headers,
  ) => {
    const memory = memoryCache();
    const built = cacheable({ ...opts, answerCache: memory.answerCache });
    const run = () =>
      built.service.search({ headers: requestHeaders, query: query() });
    const first = await run();
    const second = await run();
    return { ...built, ...memory, first, second };
  };

  it('answers the second equal request from the cache', async () => {
    const r = await searchTwice({});
    expect(r.searchHybrid).toHaveBeenCalledTimes(1);
    expect(r.classify).toHaveBeenCalledTimes(1);
    expect(r.startEarlyRetrieval).toHaveBeenCalledTimes(1);
    expect(r.second).toEqual(JSON.parse(JSON.stringify(r.first)));
    expect(isMarkedNotStorable(r.second)).toBe(false);
    expect(r.recordCacheAccess.mock.calls).toEqual([
      ['v2-answer', 'miss'],
      ['v2-list-order', 'miss'],
      ['v2-answer', 'hit'],
    ]);
  });

  it('neither reads nor stores an answer for a ranking trace', async () => {
    const memory = memoryCache();
    const { service, searchHybrid } = cacheable({
      answerCache: memory.answerCache,
    });
    await service.search({ headers, query: food() });
    const stored = memory.store.size;
    const traced = await service.search({
      headers,
      query: food(),
      rankTrace: new RankTrace(),
    });

    expect(searchHybrid).toHaveBeenCalledTimes(2);
    expect(searchHybrid.mock.calls[1][0].rankTrace).toBeInstanceOf(RankTrace);
    expect(memory.store.size).toBe(stored);
    expect(isMarkedNotStorable(traced)).toBe(true);
  });

  it('does not share an answer between two requests that differ', async () => {
    const memory = memoryCache();
    const { service, searchHybrid } = cacheable({
      answerCache: memory.answerCache,
    });
    await service.search({ headers, query: food() });
    await service.search({ headers, query: dto({ query: 'food', page: 2 }) });
    expect(searchHybrid).toHaveBeenCalledTimes(2);
  });

  const notStored = async (
    opts: Parameters<typeof build>[0],
    query?: () => V2SearchQueryDto,
    requestHeaders?: HeadersDto,
  ) => {
    const r = await searchTwice(opts, query, requestHeaders);
    expect(r.store.size).toBe(0);
    expect(r.searchHybrid.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(isMarkedNotStorable(r.first)).toBe(true);
    expect(isMarkedNotStorable(r.second)).toBe(true);
    return r;
  };

  const emergency = (score: number, floorHit = false): ClassifyResult =>
    okResult(
      {},
      {
        signals: {
          needs: { status: 'ok', scores: {} },
          emergency: { status: 'ok', score, floor_hit: floorHit },
        },
      },
    );

  it('stores a corrected search without the typed or the corrected text', async () => {
    const r = await searchTwice({ spelling: { hepatitus: 'hepatitis' } }, () =>
      dto({ query: 'help with hepatitus', page: 1, limit: 25 }),
    );
    const stored = [...r.store.values()].join().toLowerCase();
    expect(r.searchHybrid).toHaveBeenCalledTimes(1);
    expect(stored).not.toContain('help with hepatitus');
    expect(stored).not.toContain('help with hepatitis');
    expect(r.second.corrected_query).toBe('help with hepatitis');
    expect(r.second).toEqual(JSON.parse(JSON.stringify(r.first)));
  });

  describe('never stores', () => {
    it.each<[string, ClassifyResult]>([
      ['the emergency popup', emergency(0.95)],
      ['a keyword floor hit', emergency(0.001, true)],
      ['a soft emergency band', emergency(0.4)],
      ['a failed classify', errorResult()],
      [
        'a failed needs model',
        okResult(
          {},
          {
            signals: {
              needs: { status: 'error' },
              emergency: { status: 'ok', score: 0.001, floor_hit: false },
            },
          },
        ),
      ],
      [
        'a failed emergency check',
        okResult(
          {},
          {
            signals: {
              needs: { status: 'ok', scores: {} },
              emergency: { status: 'error' },
            },
          },
        ),
      ],
    ])('%s', async (_name, result) => {
      await notStored({
        classify: jest.fn().mockResolvedValue(result),
      });
    });

    it('an answer to a caller-sent U-0', async () => {
      const r = await notStored({}, () =>
        dto({ query: 'food', urgency: 'U-0' }),
      );
      expect(
        r.first.clarification.questions.some((q) => q.type === 'emergency'),
      ).toBe(true);
    });

    it('a failed classify in a limited locale', async () => {
      await notStored(
        { classify: jest.fn().mockResolvedValue(errorResult()) },
        food,
        { ...headers, 'accept-language': 'vi' },
      );
    });

    it('a search where a fallback ran (embedding, a list, a boost)', async () => {
      await notStored({
        search: jest.fn(async () => {
          noteDegraded();
          return completePage();
        }),
      });
    });

    it('an answer where the early retrieval fell back', async () => {
      await notStored({
        startEarlyRetrieval: jest.fn(() => {
          void Promise.resolve().then(() => noteDegraded());
          return { stage: undefined };
        }),
      });
    });

    it.each<[string, Record<string, unknown>]>([
      ['a timed out page', { search: { timed_out: true } }],
      ['a failed shard', { search: { _shards: { failed: 1 } } }],
      ['an unreadable total', { totalCounted: false }],
      ['failed need counts', { needCountsFailed: true }],
    ])('%s', async (_name, over) => {
      const page = completePage() as unknown as {
        search: Record<string, unknown>;
      };
      await notStored({
        search: jest.fn().mockResolvedValue({
          ...page,
          ...over,
          search: { ...page.search, ...(over.search as object) },
        }),
      });
    });

    it('an answer built on a failed tenant config read', async () => {
      await notStored({
        searchConfig: markNotStorable({}) as SearchConfigCache,
      });
    });
  });

  it('serves the next request fresh after a degraded one, then stores it', async () => {
    const memory = memoryCache();
    const classify = jest
      .fn()
      .mockResolvedValueOnce(errorResult())
      .mockResolvedValue(okResult({}));
    const { service, searchHybrid } = cacheable({
      classify,
      answerCache: memory.answerCache,
    });
    for (let i = 0; i < 3; i++) {
      await service.search({ headers, query: food() });
    }
    expect(searchHybrid).toHaveBeenCalledTimes(2);
    expect(memory.store.size).toBe(1);
  });

  it('stores nothing when the search throws', async () => {
    const memory = memoryCache();
    const { service } = build({
      search: jest.fn().mockRejectedValue(new Error('boom')),
      answerCache: memory.answerCache,
    });
    await expect(service.search({ headers, query: food() })).rejects.toThrow(
      'boom',
    );
    expect(memory.store.size).toBe(0);
  });
});

describe('V2SearchService eligibility demote', () => {
  const eligible = (groups: ClassifyResult['eligibility']) =>
    okResult({}, { eligibility: groups });
  const VET_OK: ClassifyResult['eligibility'] = {
    status: 'ok',
    codes: ['E-VET', 'E-DIS-05:hiv'],
  };
  const ON: SearchConfigCache = {};

  const run = async (
    classified: ClassifyResult,
    searchConfig: SearchConfigCache,
    query = 'help',
    lang = 'en',
  ) => {
    const built = build({
      classify: jest.fn().mockResolvedValue(classified),
      searchConfig,
    });
    let degraded = false;
    const res = await built.service.search({
      headers: { ...headers, 'accept-language': lang } as HeadersDto,
      query: dto({ query }),
    });
    degraded = isMarkedNotStorable(res);
    return { ...built, res, degraded };
  };

  it('sends the setting values of the groups when on and ok', async () => {
    const { searchHybrid } = await run(eligible(VET_OK), ON);
    expect(searchHybrid.mock.calls[0][0].eligibility).toEqual({
      values: ['E-VET', 'E-DIS-05:hiv'],
    });
  });

  it('sends an empty values list when on and ok with no groups', async () => {
    const { searchHybrid } = await run(
      eligible({ status: 'ok', codes: [] }),
      ON,
    );
    expect(searchHybrid.mock.calls[0][0].eligibility).toEqual({ values: [] });
  });

  it('sends no eligibility when AI is off, even with an ok VET', async () => {
    const { searchHybrid } = await run(eligible(VET_OK), {
      ...ON,
      ai_classification: 'off',
    });
    expect(searchHybrid.mock.calls[0][0]).not.toHaveProperty('eligibility');
  });

  it('sends no eligibility for a limited locale', async () => {
    const { searchHybrid } = await run(eligible(VET_OK), ON, 'help', 'fr');
    expect(searchHybrid.mock.calls[0][0]).not.toHaveProperty('eligibility');
  });

  it('sends no eligibility and no demote call when there is no text', async () => {
    const { searchHybrid } = await run(eligible(VET_OK), ON, '');
    expect(searchHybrid.mock.calls[0][0]).not.toHaveProperty('eligibility');
  });

  it.each(['error', 'malformed', 'failed'] as const)(
    'sends the unavailable marker and leaves degraded to the card check when the cause is %s',
    async (cause) => {
      const { searchHybrid, degraded } = await run(
        eligible({ status: 'unknown', cause }),
        ON,
      );
      expect(searchHybrid.mock.calls[0][0].eligibility).toEqual({
        values: [],
        unavailable: true,
      });
      expect(degraded).toBe(false);
    },
  );

  it.each([
    ['ok', VET_OK, 'help', 'ok'],
    ['error', { status: 'unknown', cause: 'failed' }, 'help', 'error'],
    ['malformed', { status: 'unknown', cause: 'malformed' }, 'help', 'error'],
    ['missing', { status: 'unknown', cause: 'missing' }, 'help', 'error'],
    ['ai_off', { status: 'unknown', cause: 'ai_off' }, 'help', 'skipped'],
    ['no text', VET_OK, '', 'skipped'],
  ] as const)(
    'counts the eligibility signal once per request: %s',
    async (_name, groups, query, status) => {
      const metrics = { recordEligibilitySignal: jest.fn() };
      const built = build({
        classify: jest.fn().mockResolvedValue(eligible(groups)),
        searchConfig: ON,
        metrics,
      });
      await built.service.search({
        headers: headers as HeadersDto,
        query: dto({ query }),
      });
      expect(metrics.recordEligibilitySignal.mock.calls).toEqual([[status]]);
    },
  );

  it('does not mark degraded for a missing field', async () => {
    const missing = await run(
      eligible({ status: 'unknown', cause: 'missing' }),
      ON,
    );
    expect(missing.degraded).toBe(false);
  });

  it('puts the eligibility attributes on the span, never group names', async () => {
    const attrs: Record<string, unknown> = {};
    const span = {
      setAttribute: (k: string, v: unknown) => void (attrs[k] = v),
      setAttributes: (o: Record<string, unknown>) => Object.assign(attrs, o),
      end: jest.fn(),
    };
    const spy = jest.spyOn(trace, 'getTracer').mockReturnValue({
      startActiveSpan: (_n: string, _o: object, fn: (s: object) => unknown) =>
        fn(span),
    } as any);
    try {
      await run(eligible(VET_OK), ON);
    } finally {
      spy.mockRestore();
    }
    expect(attrs['v2.eligibility.status']).toBe('ok');
    expect(attrs['v2.eligibility.cause']).toBe('none');
    expect(attrs['v2.eligibility.code_count']).toBe(2);
  });
});

describe('V2SearchService typed town (G6)', () => {
  const spokane = {
    id: 'place:5367000',
    type: 'place',
    name: 'Spokane',
    state: 'WA',
    centroid: { lat: 47.65, lng: -117.42 },
  } as RegionSummaryDto;
  const yakima = {
    id: 'place:5380010',
    type: 'place',
    name: 'Yakima',
    state: 'WA',
    centroid: { lat: 46.6, lng: -120.5 },
  } as RegionSummaryDto;
  const apply = {
    kind: 'apply',
    region: spokane,
    matched_text: 'spokane',
  };
  const typed = (resolution: object) => ({
    resolve: jest.fn().mockResolvedValue(resolution),
  });
  const withAnswerCache = () => ({
    readListOrder: jest.fn().mockResolvedValue(undefined),
    writeListOrder: jest.fn().mockResolvedValue(undefined),
    read: jest.fn().mockResolvedValue(undefined),
    write: jest.fn().mockResolvedValue(undefined),
  });

  describe('request', () => {
    it('keys the answer cache with the town switch', async () => {
      const answerCache = withAnswerCache();
      const { service } = build({
        answerCache: answerCache as unknown as V2AnswerCache,
        typedTown: typed(apply),
      });
      const query = dto({ query: 'food bank spokane', town: 'off' });
      await service.search({ headers, query });
      const { town: _town, ...rest } = query;
      void _town;
      const old = answerCacheKey({
        headers,
        query: Object.assign(new V2SearchQueryDto(), {
          ...rest,
          relevance_cutoff: 'on',
        }),
        cutoffWindow: true,
        crisisPool: CRISIS_POOL,
        town: 'off',
      });
      expect(answerCache.read.mock.calls[0][0]).toBe(old);
    });

    it('strips town from the v1 fields', async () => {
      const { service, searchHybrid } = build({});
      await service.search({
        headers,
        query: dto({ query: 'food', town: 'off' }),
      });
      expect(searchHybrid.mock.calls[0][0].query).not.toHaveProperty('town');
    });
  });

  describe('typed town', () => {
    it('a request with region still gets the town word counts, without the early retrieval', async () => {
      const town = typed(apply);
      const townWordSignals = jest
        .fn()
        .mockResolvedValue({ wordDocs: { food: 40 } });
      const { service, startEarlyRetrieval } = build({
        typedTown: town,
        townWordSignals,
        getSummaries: jest.fn().mockResolvedValue([spokane]),
      });
      await service.search({
        headers,
        query: dto({ query: 'food in Spokane', region: ['place:5363000'] }),
      });
      expect(startEarlyRetrieval).not.toHaveBeenCalled();
      expect(townWordSignals).toHaveBeenCalledTimes(1);
      const signals = town.resolve.mock.calls[0][3];
      await expect(signals).resolves.toEqual({ wordDocs: { food: 40 } });
    });

    it('a request without region does not use the counts-only read', async () => {
      const { service, townWordSignals, startEarlyRetrieval } = build({
        typedTown: typed(apply),
        getSummaries: jest.fn().mockResolvedValue([spokane]),
      });
      await service.search({
        headers,
        query: dto({ query: 'food in Spokane' }),
      });
      expect(startEarlyRetrieval).toHaveBeenCalledTimes(1);
      expect(townWordSignals).not.toHaveBeenCalled();
    });

    it('applies the town: area region, saved coords dropped, the classifier reads the text without the town', async () => {
      const town = typed(apply);
      const getSummaries = jest.fn().mockResolvedValue([spokane]);
      const { service, searchHybrid, classify, startEarlyRetrieval } = build({
        typedTown: town,
        getSummaries,
      });
      const res = await service.search({
        headers,
        query: dto({
          query: 'Food bank  Spokane?',
          coords: [-120, 47],
          region: ['place:5380010'],
        }),
      });
      expect(town.resolve).toHaveBeenCalledWith(
        'Food bank  Spokane?',
        headers['x-tenant-id'],
        'en',
        expect.any(Promise),
        { region: ['place:5380010'], coords: [-120, 47] },
      );
      const arg = searchHybrid.mock.calls[0][0];
      expect(arg.area.regionIds).toEqual(['place:5367000']);
      expect(arg.query.region).toEqual(['place:5367000']);
      expect(arg.query.coords).toBeUndefined();
      expect(getSummaries).toHaveBeenCalledWith(['place:5367000']);
      expect(startEarlyRetrieval).not.toHaveBeenCalled();
      expect(classify.mock.calls.map((c) => c[0])).toEqual(['food bank']);
      expect(res.location_used).toEqual({
        source: 'query',
        region: spokane,
        matched_text: 'spokane',
      });
      expect(res).not.toHaveProperty('location_note');
      expect(res.intent.query).toBe('Food bank  Spokane?');
    });

    it.each([
      ['with a saved region', { region: ['place:5380010'] }],
      ['with no saved area', {}],
    ])('the pins read the town word counts %s', async (_name, saved) => {
      const town = typed(apply);
      const townWordSignals = jest
        .fn()
        .mockResolvedValue({ wordDocs: { food: 40 } });
      const { service, searchPins } = build({
        typedTown: town,
        townWordSignals,
        getSummaries: jest.fn().mockResolvedValue([spokane]),
      });
      await service.pins({
        headers,
        query: dto({ query: 'Food in  Spokane', ...saved }),
      });
      expect(townWordSignals).toHaveBeenCalledTimes(1);
      expect(townWordSignals.mock.calls[0][0].query.query).toBe(
        modelText('Food in  Spokane'),
      );
      const signals = town.resolve.mock.calls[0][3];
      await expect(signals).resolves.toEqual({ wordDocs: { food: 40 } });
      expect(searchPins.mock.calls[0][0].query.region).toEqual([
        'place:5367000',
      ]);
    });

    it('a typed town drops the saved point on the list and on the pins', async () => {
      const { service, searchHybrid, searchPins } = build({
        typedTown: typed(apply),
        getSummaries: jest.fn().mockResolvedValue([spokane]),
      });
      const query = dto({
        query: 'food in Spokane',
        coords: [-122.33, 47.6],
        region: ['place:5363000'],
      });
      await service.search({ headers, query });
      await service.pins({ headers, query });
      for (const [arg] of [
        searchHybrid.mock.calls[0],
        searchPins.mock.calls[0],
      ]) {
        expect(arg.query.region).toEqual(['place:5367000']);
        expect(arg.query.coords).toBeUndefined();
      }
    });

    it('keeps the saved point when the query names no town', async () => {
      const { service, searchHybrid, searchPins } = build({
        typedTown: typed({ kind: 'none' }),
      });
      const query = dto({ query: 'food', coords: [-122.33, 47.6] });
      await service.search({ headers, query });
      await service.pins({ headers, query });
      for (const [arg] of [
        searchHybrid.mock.calls[0],
        searchPins.mock.calls[0],
      ]) {
        expect(arg.query.coords).toEqual([-122.33, 47.6]);
      }
    });

    it('the pins read no town word counts without text', async () => {
      const { service, townWordSignals } = build({});
      await service.pins({ headers, query: dto({ query: '' }) });
      expect(townWordSignals).not.toHaveBeenCalled();
    });

    it('town=off still asks the town word counts, to tell a place from a common word', async () => {
      const { service, townWordSignals } = build({
        getSummaries: jest.fn().mockResolvedValue([spokane]),
      });
      const query = dto({
        query: 'food in Spokane',
        town: 'off',
        region: ['place:5367000'],
      });
      await service.search({ headers, query });
      await service.pins({ headers, query });
      expect(townWordSignals).toHaveBeenCalledTimes(2);
    });

    it('sets no search point for a typed town', async () => {
      const { service, searchHybrid, searchPins } = build({
        typedTown: typed(apply),
        getSummaries: jest.fn().mockResolvedValue([spokane]),
      });
      const query = dto({ query: 'food in Spokane' });
      await service.search({ headers, query });
      await service.pins({ headers, query });
      for (const [arg] of [
        searchHybrid.mock.calls[0],
        searchPins.mock.calls[0],
      ]) {
        expect(arg.query.region).toEqual(['place:5367000']);
        expect(arg.query.coords).toBeUndefined();
      }
    });

    it('drops a saved distance over the area limit instead of a 400', async () => {
      const { service, searchHybrid, searchPins } = build({
        typedTown: typed(apply),
        getSummaries: jest.fn().mockResolvedValue([spokane]),
      });
      const query = dto({ query: 'food in Spokane', distance: 150 });
      await service.search({ headers, query });
      await service.pins({ headers, query });
      for (const [arg] of [
        searchHybrid.mock.calls[0],
        searchPins.mock.calls[0],
      ]) {
        expect(arg.query.distance).toBe(0);
      }
    });

    it('ranks without the typed town, on the list and on the pins', async () => {
      const { service, searchHybrid, searchPins } = build({
        typedTown: typed(apply),
        getSummaries: jest.fn().mockResolvedValue([spokane]),
      });
      const query = dto({ query: 'food pantry in Spokane' });
      await service.search({ headers, query });
      await service.pins({ headers, query });
      for (const [arg] of [
        searchHybrid.mock.calls[0],
        searchPins.mock.calls[0],
      ]) {
        expect(arg.query.query).toBe('food pantry');
        expect(arg.nameWords).toEqual(['food', 'pantry']);
      }
    });

    it.each([
      ['a picked place', { region: ['place:5370000'] }, 'food pantry'],
      ['a picked point', { coords: [-122.2, 47.6] }, 'food pantry'],
      ['no picked place', {}, 'food pantry in spokane'],
    ])(
      'town=off with %s ranks "food pantry in Spokane" as "%s"',
      async (_name, place, expected) => {
        const { service, searchHybrid, searchPins } = build({
          typedTown: typed(apply),
          getSummaries: jest.fn().mockResolvedValue([spokane]),
        });
        const query = dto({
          query: 'food pantry in Spokane',
          town: 'off',
          ...(place as object),
        });
        await service.search({ headers, query });
        await service.pins({ headers, query });
        for (const [arg] of [
          searchHybrid.mock.calls[0],
          searchPins.mock.calls[0],
        ]) {
          expect(arg.query.query).toBe(expected);
        }
      },
    );

    it.each([
      ['en', 'shelter near Spokane', 'shelter'],
      ['en', 'food for Spokane', 'food'],
      ['en', 'walk in clinic Spokane', 'walk in clinic'],
      ['es', 'refugio en Spokane', 'refugio'],
      ['es', 'comida para Spokane', 'comida'],
      ['es', 'ayuda con renta Spokane', 'ayuda con renta'],
    ])(
      '%s: ranking and the model read the same words for "%s"',
      async (lang, text, expected) => {
        const { service, classify, searchHybrid } = build({
          typedTown: typed(apply),
          getSummaries: jest.fn().mockResolvedValue([spokane]),
        });
        await service.search({
          headers: { ...headers, 'accept-language': lang },
          query: dto({ query: text }),
        });
        expect(searchHybrid.mock.calls[0][0].query.query).toBe(expected);
        expect(classify.mock.calls[0][0]).toBe(expected);
      },
    );

    describe('a typed street address', () => {
      /** The five address words, wherever "400" stands in the text. */
      const spanIn = (text: string, words: number) => {
        const from = text.split(' ').indexOf('400');
        return { from, to: from + words };
      };
      const townWith = (text: string, words = 4) => ({
        ...apply,
        address: spanIn(text, words),
      });
      const point = {
        id: '',
        type: 'address',
        name: '400 Broad Street, Spokane',
        state: 'WA',
        centroid: { lat: 47.65, lng: -117.41 },
      };
      const callsFor = async (
        text: string,
        town: object = townWith(text),
        extra: object = {},
      ) => {
        const { service, searchHybrid, searchPins, classify } = build({
          typedTown: typed(town),
          getSummaries: jest.fn().mockResolvedValue([spokane]),
        });
        const query = dto({ query: text, ...extra });
        const answer = await service.search({ headers, query });
        await service.pins({ headers, query });
        const calls = [
          searchHybrid.mock.calls[0][0],
          searchPins.mock.calls[0][0],
        ];
        return { calls, classify, answer };
      };

      it.each([
        ['food 400 Broad St Spokane WA', 'food', 4],
        ['food 400 Broad St., Spokane, WA', 'food', 4],
        ['400 Broad St Spokane food for 3 kids', 'food for 3 kids', 4],
        ['food near 400 Broad St in Spokane', 'food', 5],
        ['food 400 Westlake Ave Spokane', 'food', 4],
      ])(
        'ranks %s as %s, on the list and on the pins',
        async (text, ranked, words) => {
          const { calls } = await callsFor(text, townWith(text, words));
          for (const { query } of calls) {
            expect(query.query).toBe(ranked);
            expect(query.region).toEqual(['place:5367000']);
          }
        },
      );

      it('leaves out a street whose spelling was corrected', async () => {
        const { service, searchHybrid } = build({
          typedTown: typed(townWith('food 400 Wetlake Ave Spokane')),
          getSummaries: jest.fn().mockResolvedValue([spokane]),
          spelling: { wetlake: 'westlake' },
        });
        await service.search({
          headers,
          query: dto({ query: 'food 400 Wetlake Ave Spokane' }),
        });
        expect(searchHybrid.mock.calls[0][0].query.query).toBe('food');
      });

      it('the danger check still reads the street', async () => {
        const { classify } = await callsFor('food 400 Broad St Spokane WA');
        expect(classify.mock.calls[0][0]).toBe('food 400 broad st');
      });

      it('an address alone lists the area', async () => {
        const { calls } = await callsFor('400 Broad St Spokane WA');
        for (const { query } of calls) {
          expect(query.query).toBe('');
          expect(query.region).toEqual(['place:5367000']);
        }
      });

      describe('the geocoder is sure', () => {
        const text = 'food 400 Broad St Spokane';
        const sure = {
          kind: 'apply',
          region: point,
          matched_text: '400 broad st spokane',
          address: spanIn(text, 4),
        };

        it('searches 10 miles around the point, not the chosen region', async () => {
          const { calls } = await callsFor(text, sure, {
            region: ['place:5363000'],
            distance: 5,
          });
          for (const { query } of calls) {
            expect(query.query).toBe('food');
            expect(query.region).toBeUndefined();
            expect(query.coords).toEqual([-117.41, 47.65]);
            expect(query.distance).toBe(10);
            expect(query).not.toHaveProperty('address_distance');
          }
        });

        it.each([0, 25])('searches the sent address_distance %s', async (d) => {
          const { calls } = await callsFor(text, sure, { address_distance: d });
          for (const { query } of calls) expect(query.distance).toBe(d);
        });

        it('says the address, and nothing stores the answer', async () => {
          const { answer } = await callsFor(text, sure);
          expect(answer.location_used).toEqual({
            source: 'query',
            region: point,
            matched_text: '400 broad st spokane',
          });
          expect(isMarkedNotStorable(answer)).toBe(true);
        });

        it('a danger sign offers the address and keeps the chosen place', async () => {
          const { calls, answer } = await callsFor(text, sure, {
            region: ['place:5363000'],
            urgency: 'U-0',
          });
          expect(calls[0].query.region).toEqual(['place:5363000']);
          expect(answer.location_note?.options[0].region).toEqual(point);
        });
      });

      it.each([
        ['food 400 Broad St Spokane', 'food'],
        ['400 Broad St Spokane', ''],
      ])(
        'town=off: %s searches the sent point for "%s"',
        async (text, ranked) => {
          const { calls, answer } = await callsFor(text, townWith(text), {
            town: 'off',
            coords: [-117.41, 47.65],
            distance: 25,
          });
          for (const { query } of calls) {
            expect(query.query).toBe(ranked);
            expect(query.coords).toEqual([-117.41, 47.65]);
            expect(query.distance).toBe(25);
          }
          expect(answer.location_used).toEqual({ source: 'request' });
        },
      );

      it('an address that is not sure stands beside the town', async () => {
        const text = 'food 400 Broad St Spokane';
        const { calls, answer } = await callsFor(text, {
          ...townWith(text),
          offers: [{ region: point, matched_text: '400 broad st spokane' }],
        });
        expect(calls[0].query.region).toEqual(['place:5367000']);
        expect(answer.location_used?.region?.id).toBe('place:5367000');
        expect(answer.location_note?.options[0].region).toEqual(point);
        expect(isMarkedNotStorable(answer)).toBe(true);
      });
    });

    describe('the words a name is read from', () => {
      const readings = async (
        text: string,
        over: Parameters<typeof build>[0] = {},
        extra: Record<string, unknown> = {},
      ) => {
        const { service, searchHybrid, searchPins } = build({
          typedTown: typed(apply),
          getSummaries: jest.fn().mockResolvedValue([spokane]),
          ...over,
        });
        const query = dto({ query: text, ...extra });
        await service.search({ headers, query });
        await service.pins({ headers, query });
        return [searchHybrid.mock.calls[0][0], searchPins.mock.calls[0][0]];
      };

      it.each([
        ['page 1', {}],
        ['a later page', { page: 2 }],
        ['a picked region', { region: ['place:5363000'] }],
      ])(
        'without and with the typed place, on the list and on the pins: %s',
        async (_name, extra) => {
          for (const arg of await readings('Spokane Food Bank', {}, extra)) {
            expect(arg.query.region).toEqual(['place:5367000']);
            expect(arg.nameWords).toEqual(['food', 'bank']);
            expect(arg.nameWordsWithPlace).toEqual(['spokane', 'food', 'bank']);
          }
        },
      );

      it.each([
        ['no typed place', 'Spokane Food Bank', { kind: 'none' as const }],
        ['only the place', 'Spokane', apply],
      ])('one reading at most: %s', async (_name, text, town) => {
        const args = await readings(text, { typedTown: typed(town) });
        for (const arg of args) {
          expect(arg).not.toHaveProperty('nameWordsWithPlace');
        }
      });

      it('the notice holds the name with its place', async () => {
        const { service } = build({
          typedTown: typed(apply),
          getSummaries: jest.fn().mockResolvedValue([spokane]),
          search: jest.fn().mockResolvedValue({
            ...hybridResponse(),
            nameClaim: {
              status: 'ok',
              org_ids: ['o1'],
              veto: null,
              pins: [],
              named: {
                typed: ['spokane', 'food', 'bank'],
                words: ['spokane', 'food', 'bank'],
                names: ['Spokane Food Bank'],
              },
            },
          }),
        });
        const res = await service.search({
          headers,
          query: dto({ query: 'Spokane Food Bank' }),
        });
        expect(
          (res as { named_organization?: unknown }).named_organization,
        ).toEqual({
          organization_name: 'Spokane Food Bank',
          words: 'Spokane Food Bank',
        });
      });
    });

    it.each([
      'Spokane',
      'in Spokane',
      'near Spokane',
      'ok Spokane',
      'spokane, WA',
    ])(
      'lists the area like an empty query when the text holds only the place: %p',
      async (text) => {
        const { service, searchHybrid, searchPins, classify } = build({
          typedTown: typed(apply),
          getSummaries: jest.fn().mockResolvedValue([spokane]),
          search: jest.fn().mockResolvedValue({
            ...hybridResponse(),
            judges: { keyword_top: 0, vector_top: 0 },
          }),
        });
        const query = dto({ query: text });
        const res = await service.search({ headers, query });
        await service.pins({ headers, query });
        for (const [arg] of [
          searchHybrid.mock.calls[0],
          searchPins.mock.calls[0],
        ]) {
          expect(arg.query.query).toBe('');
          expect(arg.query.relevance_cutoff).toBe('off');
          expect(arg.query.region).toEqual(['place:5367000']);
          expect(arg.nameWords).toBeUndefined();
          expect(arg.needScores ?? []).toEqual([]);
        }
        expect(classify).toHaveBeenCalledTimes(2);
        expect(res.weak_match).toBe(false);
        expect(res.intent.query).toBe(text);
        expect(res.location_used).toMatchObject({ source: 'query' });
      },
    );

    describe('a ZIP typed alone', () => {
      const zip = {
        ...spokane,
        id: 'zip:98101',
        type: 'zip',
        name: '98101',
      } as RegionSummaryDto;

      const ask = async (
        text: string,
        opts: {
          score?: number;
          floorHit?: boolean;
          classified?: ClassifyResult;
          place?: { region: RegionSummaryDto; matched_text: string };
          lang?: string;
          urgency?: 'U-0';
        } = {},
      ) => {
        const {
          score = 0.99,
          floorHit = false,
          place = { region: zip, matched_text: '98101' },
          lang = 'en',
          urgency,
        } = opts;
        const { service, searchHybrid, searchPins } = build({
          classify: jest.fn().mockResolvedValue(
            opts.classified ??
              okResult(
                {},
                {
                  signals: {
                    needs: { status: 'ok', scores: {} },
                    emergency: { status: 'ok', score, floor_hit: floorHit },
                  },
                },
              ),
          ),
          typedTown: typed({ kind: 'apply', ...place }),
          getSummaries: jest.fn().mockResolvedValue([place.region]),
        });
        const request = {
          headers: { ...headers, 'accept-language': lang } as HeadersDto,
          query: dto({ query: text, ...(urgency && { urgency }) }),
        };
        const res = await service.search(request);
        await service.pins(request);
        return {
          res,
          sent: [searchHybrid.mock.calls[0][0], searchPins.mock.calls[0][0]],
          emergency: res.clarification.questions.find(
            (q) => q.kind === 'emergency',
          ),
        };
      };

      const expectArea = ({
        res,
        sent,
        emergency,
      }: Awaited<ReturnType<typeof ask>>) => {
        for (const arg of sent) {
          expect(arg.query.query).toBe('');
          expect(arg.query.region).toEqual(['zip:98101']);
        }
        expect(emergency).toBeUndefined();
        expect(res.location_used).toMatchObject({ source: 'query' });
        expect(res).not.toHaveProperty('location_note');
      };

      const expectOffered = ({
        res,
        sent,
      }: Awaited<ReturnType<typeof ask>>) => {
        for (const arg of sent) {
          expect(arg.query.query).not.toBe('');
          expect(arg.query.region).toBeUndefined();
        }
        expect(res.location_note).toMatchObject({ type: 'offer' });
      };

      it.each(
        ['98101', ' 98101 ', 'in 98101', 'near 98101', '98101, WA'].flatMap(
          (text) => [0.4, 0.99].map((score) => [text, score] as const),
        ),
      )(
        'lists the area when only the model reads danger: %p at %p',
        async (text, score) => {
          expectArea(await ask(text, { score }));
        },
      );

      it('lists the area after a Spanish lead word', async () => {
        expectArea(await ask('en 98101', { lang: 'es' }));
      });

      it('keeps a crisis keyword hit', async () => {
        const answer = await ask('98101', { floorHit: true });
        expectOffered(answer);
        expect(answer.emergency).toBeDefined();
      });

      it('keeps the model guess when other words stand next to the ZIP', async () => {
        const answer = await ask('my toddler ate my meds 98101');
        expectOffered(answer);
        expect(answer.emergency).toBeDefined();
      });

      it.each(['\u{1F198} 98101', '98101\u{1F198}', '\u{1F52B} in 98101'])(
        'keeps the model guess when an emoji stands next to the ZIP: %p',
        async (text) => {
          const answer = await ask(text);
          expectOffered(answer);
          expect(answer.emergency).toBeDefined();
        },
      );

      it.each([
        [0.4, false],
        [0.99, true],
      ])(
        'does not list the area for function words that read as danger: at %p',
        async (score, asks) => {
          const { sent, emergency } = await ask('I cant do this, Spokane', {
            score,
            place: { region: spokane, matched_text: 'spokane' },
          });
          for (const arg of sent) expect(arg.query.query).not.toBe('');
          expect(Boolean(emergency)).toBe(asks);
        },
      );

      it('offers the place when the emergency read failed', async () => {
        expectOffered(await ask('98101', { classified: errorResult() }));
      });

      it('does not list the area for a caller U-0', async () => {
        expectOffered(await ask('98101', { urgency: 'U-0' }));
      });
    });

    it.each(['211 Spokane', '5 Spokane', '\ubc25 Spokane'])(
      'keeps the text when a number or a one-letter word stands next to the place: %p',
      async (text) => {
        const { service, searchHybrid } = build({
          typedTown: typed(apply),
          getSummaries: jest.fn().mockResolvedValue([spokane]),
        });
        await service.search({ headers, query: dto({ query: text }) });
        expect(searchHybrid.mock.calls[0][0].query.query).not.toBe('');
      },
    );

    it('keeps the text and its soft emergency card when the other words are all function words', async () => {
      const { service, searchHybrid } = build({
        classify: jest.fn().mockResolvedValue(
          okResult(
            {},
            {
              signals: {
                needs: { status: 'ok', scores: {} },
                emergency: { status: 'ok', score: 0.001, floor_hit: true },
              },
            },
          ),
        ),
        typedTown: typed(apply),
        getSummaries: jest.fn().mockResolvedValue([spokane]),
      });
      await service.search({
        headers,
        query: dto({ query: 'I cant do this, Spokane' }),
      });
      expect(searchHybrid.mock.calls[0][0].query.query).not.toBe('');
    });

    it('keeps an organization named after its town in the text when the town is only offered', async () => {
      const { service, searchHybrid } = build({
        typedTown: typed({
          kind: 'offer',
          reason: 'weak_match',
          options: [{ region: spokane, matched_text: 'spokane' }],
        }),
      });
      await service.search({
        headers,
        query: dto({ query: 'Spokane Food Bank' }),
      });
      const [arg] = searchHybrid.mock.calls[0];
      expect(arg.query.query).toBe('spokane food bank');
      expect(arg.nameWords).toContain('spokane');
    });

    it('town=off: the typed town is not used, a caller location is the source', async () => {
      const town = typed(apply);
      const { service, searchHybrid } = build({ typedTown: town });
      const res = await service.search({
        headers,
        query: dto({
          query: 'food bank spokane',
          town: 'off',
          coords: [-120, 47],
        }),
      });
      expect(res.location_used).toEqual({ source: 'request' });
      expect(res).not.toHaveProperty('location_note');
      expect(searchHybrid.mock.calls[0][0].query.coords).toEqual([-120, 47]);
      expect(searchHybrid.mock.calls[0][0].query).not.toHaveProperty('town');
    });

    it('no town and a sent region: source request; nothing sent: none', async () => {
      const { service } = build({});
      const region = await service.search({
        headers,
        query: dto({ query: 'food', region: ['place:5380010'] }),
      });
      expect(region.location_used).toEqual({ source: 'request' });
      const plain = await service.search({
        headers,
        query: dto({ query: 'food' }),
      });
      expect(plain.location_used).toEqual({ source: 'none' });
    });

    it('no text: no lookup', async () => {
      const town = typed(apply);
      const { service } = build({ typedTown: town });
      const res = await service.search({ headers, query: dto({}) });
      expect(town.resolve).not.toHaveBeenCalled();
      expect(res.location_used).toEqual({ source: 'none' });
    });

    it('an offer changes no Region and returns location_note', async () => {
      const options = [
        { region: spokane, matched_text: 'spokane' },
        { region: yakima, matched_text: 'yakima' },
      ];
      const { service, searchHybrid } = build({
        typedTown: typed({
          kind: 'offer',
          reason: 'several_places',
          options,
        }),
      });
      const res = await service.search({
        headers,
        query: dto({ query: 'spokane to yakima bus', coords: [-120, 47] }),
      });
      const arg = searchHybrid.mock.calls[0][0];
      expect(arg).not.toHaveProperty('area');
      expect(arg.query.coords).toEqual([-120, 47]);
      expect(res.location_used).toEqual({ source: 'request' });
      expect(res.location_note).toEqual({
        type: 'offer',
        reason: 'several_places',
        options,
      });
    });

    it('keys the answer cache by town=off, not by a lookup', async () => {
      const keyOf = async (resolution: object, town?: 'off') => {
        const answerCache = withAnswerCache();
        const typedTown = typed(resolution);
        const { service } = build({
          answerCache: answerCache as unknown as V2AnswerCache,
          typedTown,
        });
        let lookupsAtRead = -1;
        answerCache.read.mockImplementation(() => {
          lookupsAtRead = typedTown.resolve.mock.calls.length;
          return Promise.resolve(undefined);
        });
        await service.search({
          headers,
          query: dto({ query: 'food spokane', ...(town && { town }) }),
        });
        expect(lookupsAtRead).toBe(0);
        return answerCache.read.mock.calls[0][0] as string;
      };
      const keys = [await keyOf(apply), await keyOf(apply, 'off')];
      expect(new Set(keys).size).toBe(keys.length);
      expect(await keyOf({ kind: 'none' })).toBe(keys[0]);
    });

    it('starts classify and the early retrieval while the lookup runs', async () => {
      let endLookup: (v: unknown) => void = () => undefined;
      const resolve = jest.fn(() => new Promise((done) => (endLookup = done)));
      const town = {
        resolve,
        begin: jest.fn(() => {
          const outcome = resolve();
          return {
            outcome,
            quick: Promise.resolve([
              { matched_text: 'spokane', state: 'WA', sure: true },
            ]),
            places: outcome.then(placesOf),
          };
        }),
      };
      const { service, startEarlyRetrieval, classify } = build({
        typedTown: town,
      });
      const pending = service.search({
        headers,
        query: dto({ query: 'food spokane' }),
      });
      await new Promise((resolve) => setImmediate(resolve));
      expect(town.resolve).toHaveBeenCalledTimes(1);
      expect(startEarlyRetrieval).toHaveBeenCalledTimes(1);
      expect(classify).toHaveBeenCalledTimes(1);
      endLookup({ kind: 'none' });
      await pending;
    });

    it('an applied town drops the early retrieval built for the request location', async () => {
      const { service, startEarlyRetrieval, searchHybrid } = build({
        typedTown: typed(apply),
      });
      await service.search({
        headers,
        query: dto({ query: 'food spokane', coords: [-122.3, 47.6] }),
      });
      expect(startEarlyRetrieval).toHaveBeenCalledTimes(1);
      const call = searchHybrid.mock.calls[0][0];
      expect(call).not.toHaveProperty('early');
      expect(call.query.coords).toBeUndefined();
      expect(call.area).toBeDefined();
    });

    describe('classify reads the text without the town', () => {
      const tacoma = {
        kind: 'apply',
        region: { ...spokane, id: 'place:5370000', name: 'Tacoma' },
        matched_text: 'tacoma',
      };
      const quickTown = (
        quick: object | object[] | undefined,
        resolution: object,
        places: object[] = placesOf(resolution),
      ) => {
        const resolve = jest.fn().mockResolvedValue(resolution);
        return {
          resolve,
          begin: jest.fn((...args: unknown[]) => ({
            outcome: resolve(...args),
            quick: Promise.resolve([quick ?? []].flat()),
            places: Promise.resolve(places),
          })),
        };
      };
      const tacomaQuick = { matched_text: 'tacoma', state: 'WA', sure: true };

      it('classifies food for food in tacoma', async () => {
        const { service, classify } = build({
          typedTown: quickTown(tacomaQuick, tacoma),
        });
        await service.search({
          headers,
          query: dto({ query: 'food in tacoma' }),
        });
        expect(classify.mock.calls[0][0]).toBe('food');
      });

      it('strips in, near, for or at before the town and keeps other words', async () => {
        const { service, classify } = build({
          typedTown: quickTown(tacomaQuick, tacoma),
        });
        await service.search({
          headers,
          query: dto({ query: 'food near tacoma' }),
        });
        await service.search({
          headers,
          query: dto({ query: 'food for tacoma' }),
        });
        await service.search({
          headers,
          query: dto({ query: 'shelter at tacoma' }),
        });
        await service.search({
          headers,
          query: dto({ query: 'food with tacoma' }),
        });
        expect(classify.mock.calls.map((c) => c[0])).toEqual([
          'food',
          'food',
          'shelter',
          'food with',
        ]);
      });

      it('makes one call, for the emergency, the urgency and the needs', async () => {
        const { service, classify } = build({
          typedTown: quickTown(tacomaQuick, tacoma),
        });
        await service.search({
          headers,
          query: dto({ query: 'food in tacoma' }),
        });
        const inputs = classify.mock.calls.map((c) => c[0]);
        expect(inputs).toEqual(['food']);
      });

      describe('the danger answer is the same with and without a typed town', () => {
        const CUES: Record<string, number> = {
          'dv help': 0.95,
          'please help': 0.78,
          'so alone': 0.4,
          i: 0.4,
          food: 0.01,
          '\u0644\u0627 \u0627\u0631\u064a\u062f \u0627\u0644\u0639\u064a\u0634': 0.99,
          '\u092e\u0941\u091d\u0947 \u092e\u0930\u0928\u093e \u0939\u0948': 0.99,
        };
        const ask = async (
          query: string,
          quick: object | undefined,
          over: { town?: 'off' } = {},
        ) => {
          const { service, searchHybrid } = build({
            typedTown: quickTown(quick, quick ? tacoma : { kind: 'none' }),
            classify: jest.fn((text: string) =>
              Promise.resolve(
                okResult(
                  {},
                  {
                    signals: {
                      needs: { status: 'ok', scores: {} },
                      emergency: {
                        status: 'ok',
                        score: CUES[text] ?? (quick ? 0.1 : 0),
                        floor_hit: false,
                      },
                    },
                  },
                ),
              ),
            ),
          });
          const res = await service.search({
            headers,
            query: dto({ query, ...over }),
          });
          const danger = res.clarification.questions.find(
            (q) => q.kind === 'emergency',
          );
          return {
            res,
            danger: danger?.placement ?? 'none',
            pinned: Boolean(searchHybrid.mock.calls[0][0].crisisPins),
          };
        };

        it.each([
          ['dv help', 'popup'],
          ['please help', 'popup'],
          ['so alone', 'with_results'],
          ['i', 'none'],
          ['food', 'none'],
          [
            '\u0644\u0627 \u0627\u0631\u064a\u062f \u0627\u0644\u0639\u064a\u0634',
            'popup',
          ],
          [
            '\u092e\u0941\u091d\u0947 \u092e\u0930\u0928\u093e \u0939\u0948',
            'popup',
          ],
        ])('%s: %s', async (text, expected) => {
          const alone = await ask(text, undefined);
          const inTown = await ask(`${text} in tacoma`, tacomaQuick);
          expect(alone.danger).toBe(expected);
          expect(inTown.danger).toBe(expected);
          expect(inTown.pinned).toBe(alone.pinned);
        });

        it('keeps the danger after the person picks the offered town (town=off)', async () => {
          const { res, danger } = await ask('dv help in tacoma', tacomaQuick, {
            town: 'off',
          });
          expect(danger).toBe('popup');
          expect(res.location_used).toEqual({ source: 'none' });
        });
      });

      it('keeps the comma after the town, so a danger clause stays its own clause', async () => {
        const { service, classify } = build({
          typedTown: quickTown(tacomaQuick, tacoma),
        });
        await service.search({
          headers,
          query: dto({ query: 'food in Tacoma, dv help' }),
        });
        expect(classify.mock.calls.map((c) => c[0])).toEqual(['food, dv help']);
      });

      it.each([
        ['i want to hurt myself', 'hurt', undefined],
        ['i have no hope', 'hope', undefined],
        ['i want to hurt myself', 'hurt', 'off' as const],
      ])(
        'a crisis word that the full lookup does not take for a town keeps the danger: %s (%s, town=%s)',
        async (query, townWord, town) => {
          const { service, classify } = build({
            typedTown: quickTown(
              { matched_text: townWord, state: 'WA', sure: true },
              { kind: 'none' },
            ),
            classify: jest.fn((text: string) =>
              Promise.resolve(
                okResult(
                  {},
                  {
                    signals: {
                      needs: { status: 'ok', scores: {} },
                      emergency: {
                        status: 'ok',
                        score: text === query ? 0.9 : 0.1,
                        floor_hit: false,
                      },
                    },
                  },
                ),
              ),
            ),
          });
          const res = await service.search({
            headers,
            query: dto({ query, town }),
          });
          expect(classify).toHaveBeenLastCalledWith(
            query,
            expect.anything(),
            expect.anything(),
          );
          expect(res.clarification.questions[0].kind).toBe('emergency');
        },
      );

      it('a failed call is not made again on the full text, and the answer is not storable', async () => {
        const { service, classify } = build({
          typedTown: quickTown(tacomaQuick, tacoma),
          classify: jest.fn().mockResolvedValue(errorResult()),
        });
        const res = await service.search({
          headers,
          query: dto({ query: 'dv help in tacoma' }),
        });
        expect(classify).toHaveBeenCalledTimes(1);
        expect(isMarkedNotStorable(res)).toBe(true);
      });

      it('waits for a slow town check, so the danger read never holds the town', async () => {
        let endQuick: (v: unknown) => void = () => undefined;
        const town = {
          resolve: jest.fn(),
          begin: jest.fn(() => ({
            quick: new Promise((resolve) => (endQuick = resolve)),
            places: Promise.resolve([tacomaQuick]),
            outcome: Promise.resolve(tacoma),
          })),
        };
        const { service, classify } = build({ typedTown: town });
        const pending = service.search({
          headers,
          query: dto({ query: 'dv help in tacoma' }),
        });
        await new Promise((resolve) => setTimeout(resolve, 350));
        expect(classify).not.toHaveBeenCalled();
        endQuick([tacomaQuick]);
        await pending;
        expect(classify.mock.calls.map((c) => c[0])).toEqual(['dv help']);
      });

      it('classifies the full text when the town is all the text', async () => {
        const { service, classify } = build({
          typedTown: quickTown(tacomaQuick, tacoma),
        });
        await service.search({ headers, query: dto({ query: 'tacoma' }) });
        expect(classify.mock.calls[0][0]).toBe('tacoma');
      });

      const scored = (score: number, floor_hit = false) =>
        jest.fn().mockResolvedValue(
          okResult(
            {},
            {
              signals: {
                needs: { status: 'ok', scores: {} },
                emergency: { status: 'ok', score, floor_hit },
              },
            },
          ),
        );
      const dangerAsked = (res: {
        clarification: { questions: { kind: string }[] };
      }) => res.clarification.questions.some((q) => q.kind === 'emergency');
      const zipQuick = { matched_text: '98402', state: 'WA', sure: true };
      const homeQuick = { matched_text: 'home', state: 'WA', sure: true };

      it('reads a text with a common-word town and a real one without the real one only', async () => {
        const { service, classify } = build({
          typedTown: quickTown([homeQuick, tacomaQuick], tacoma, [tacomaQuick]),
          classify: jest.fn((text: string) =>
            scored(text === 'he hits me at home' ? 0.9 : 0.1)(),
          ),
        });
        const res = await service.search({
          headers,
          query: dto({ query: 'he hits me at home in tacoma' }),
        });
        expect(classify.mock.calls[classify.mock.calls.length - 1][0]).toBe(
          'he hits me at home',
        );
        expect(dangerAsked(res)).toBe(true);
      });

      it.each([
        ['food in tacoma', [tacomaQuick], 'food'],
        ['food in Tacoma, WA 98402', [tacomaQuick, zipQuick], 'food'],
      ])(
        'classifies once when the confirmed places read the same: %s',
        async (query, places, read) => {
          const { service, classify } = build({
            typedTown: quickTown(places, tacoma, places),
          });
          await service.search({ headers, query: dto({ query }) });
          expect(classify.mock.calls.map((c) => c[0])).toEqual([read]);
        },
      );

      it.each([
        [false, false, {}],
        [true, true, {}],
        [false, false, { town: 'off' as const, region: ['place:5370000'] }],
        [true, true, { town: 'off' as const, region: ['place:5370000'] }],
        [false, true, { town: 'off' as const }],
      ])(
        'places alone: floor_hit %s asks the danger question: %s (%j)',
        async (floorHit, asked, over) => {
          const places = [tacomaQuick, zipQuick];
          const { service } = build({
            typedTown: quickTown(
              places,
              {
                kind: 'offer',
                reason: 'several_places',
                options: [tacoma, tacoma],
              },
              places,
            ),
            classify: scored(0.45, floorHit),
            getSummaries: jest.fn().mockResolvedValue([tacoma.region]),
          });
          const res = await service.search({
            headers,
            query: dto({ query: 'Tacoma, WA 98402', ...over }),
          });
          expect(dangerAsked(res)).toBe(asked);
        },
      );

      it('keeps the danger for one doubtful name alone', async () => {
        const hurt = { matched_text: 'hurt', state: 'WA', sure: false };
        const { service } = build({
          typedTown: quickTown(
            { ...hurt, sure: true },
            {
              kind: 'offer',
              reason: 'weak_match',
              options: [{ ...tacoma, matched_text: 'hurt' }],
            },
            [hurt],
          ),
          classify: scored(0.9),
        });
        const res = await service.search({
          headers,
          query: dto({ query: 'hurt' }),
        });
        expect(dangerAsked(res)).toBe(true);
      });

      it('classifies the full text when no town is found', async () => {
        const { service, classify } = build({
          typedTown: quickTown(undefined, { kind: 'none' }),
        });
        await service.search({
          headers,
          query: dto({ query: 'food in tacoma' }),
        });
        expect(classify.mock.calls[0][0]).toBe('food in tacoma');
      });

      it('does not wait for the slow town check before it classifies', async () => {
        let endOutcome: (v: unknown) => void = () => undefined;
        const town = {
          resolve: jest.fn(),
          begin: jest.fn(() => {
            const outcome = new Promise((resolve) => (endOutcome = resolve));
            return {
              quick: Promise.resolve([tacomaQuick]),
              places: outcome.then(placesOf),
              outcome,
            };
          }),
        };
        const { service, classify } = build({ typedTown: town });
        const pending = service.search({
          headers,
          query: dto({ query: 'food in tacoma' }),
        });
        await new Promise((resolve) => setImmediate(resolve));
        expect(classify).toHaveBeenCalledTimes(1);
        endOutcome({ kind: 'none' });
        await pending;
      });

      it('classifies the same stripped text for the pins', async () => {
        const { service, classify } = build({
          typedTown: quickTown(tacomaQuick, tacoma),
        });
        await service.pins({
          headers,
          query: dto({ query: 'food in tacoma' }),
        });
        expect(classify.mock.calls[0][0]).toBe('food');
      });

      it('a crisis text keeps its stop words before the town', async () => {
        const { service, classify } = build({
          typedTown: quickTown(tacomaQuick, tacoma),
        });
        await service.search({
          headers,
          query: dto({ query: 'i want to kill myself in tacoma' }),
        });
        expect(classify.mock.calls[0][0]).toBe('i want to kill myself');
      });

      it('a crisis text with a town still reaches the emergency band', async () => {
        const { service } = build({
          typedTown: quickTown(tacomaQuick, tacoma),
          classify: jest.fn().mockResolvedValue(
            okResult(
              {},
              {
                signals: {
                  needs: { status: 'ok', scores: {} },
                  emergency: { status: 'ok', score: 0.9, floor_hit: true },
                },
              },
            ),
          ),
        });
        const res = await service.search({
          headers,
          query: dto({ query: 'i want to kill myself in tacoma' }),
        });
        expect(res.location_used).toEqual({ source: 'none' });
        expect(res.location_note).toMatchObject({ type: 'offer' });
        expect(res.clarification.questions[0].kind).toBe('emergency');
      });
    });

    describe('emergency query', () => {
      const popup = () =>
        okResult(
          {},
          {
            signals: {
              needs: { status: 'ok', scores: {} },
              emergency: { status: 'ok', score: 0.9, floor_hit: false },
            },
          },
        );

      it.each([
        [
          'a popup band',
          { classify: () => popup(), over: {} as { urgency?: 'U-0' } },
        ],
        [
          'a caller U-0',
          { classify: () => okResult({}), over: { urgency: 'U-0' as const } },
        ],
        [
          'a failed emergency check',
          { classify: () => errorResult(), over: {} as { urgency?: 'U-0' } },
        ],
      ])('offers instead of applying the town on %s', async (_label, c) => {
        const { service, searchHybrid } = build({
          typedTown: typed(apply),
          classify: jest.fn().mockResolvedValue(c.classify()),
        });
        const res = await service.search({
          headers,
          query: dto({ query: 'food spokane', ...c.over }),
        });
        expect(res.location_used).toEqual({ source: 'none' });
        expect(res.location_note).toMatchObject({
          type: 'offer',
          reason: 'weak_match',
        });
        const call = searchHybrid.mock.calls[0][0];
        expect(call.query.region).toBeUndefined();
        expect(call.area).toBeUndefined();
      });

      it('applies the town on a non-emergency query', async () => {
        const { service } = build({ typedTown: typed(apply) });
        const res = await service.search({
          headers,
          query: dto({ query: 'food spokane' }),
        });
        expect(res.location_used).toMatchObject({ source: 'query' });
      });
    });

    it('a town that does not apply keeps the early retrieval', async () => {
      const early = { stage: Promise.resolve(undefined) };
      const { service, searchHybrid } = build({
        typedTown: typed({ kind: 'none' }),
        startEarlyRetrieval: jest.fn().mockReturnValue(early),
      });
      await service.search({
        headers,
        query: dto({ query: 'food bank', coords: [-122.3, 47.6] }),
      });
      expect(searchHybrid.mock.calls[0][0].early).toBe(early);
      expect(searchHybrid.mock.calls[0][0].query.coords).toEqual([
        -122.3, 47.6,
      ]);
    });

    it('a failed lookup answers without a town and is not storable', async () => {
      const { service } = build({
        typedTown: typed({ kind: 'none', failed: true }),
      });
      const res = await service.search({
        headers,
        query: dto({ query: 'food spokane' }),
      });
      expect(isMarkedNotStorable(res)).toBe(true);
      expect(res.location_used).toEqual({
        source: 'none',
        town_lookup_failed: true,
      });
    });

    it('a clean answer with a town is storable', async () => {
      const answerCache = withAnswerCache();
      const { service } = build({
        answerCache: answerCache as unknown as V2AnswerCache,
        typedTown: typed(apply),
        getSummaries: jest.fn().mockResolvedValue([spokane]),
      });
      const res = await service.search({
        headers,
        query: dto({ query: 'help' }),
      });
      expect(isMarkedNotStorable(res)).toBe(false);
      expect(answerCache.write).toHaveBeenCalledTimes(1);
    });

    it('an emergency text with a town asks the same emergency question', async () => {
      const emergency = okResult(
        {},
        {
          signals: {
            needs: { status: 'ok', scores: {} },
            emergency: { status: 'ok', score: 0.9, floor_hit: false },
          },
        },
      );
      const ask = async (withTown: boolean) => {
        const { service } = build({
          classify: jest.fn().mockResolvedValue(emergency),
          typedTown: typed(withTown ? apply : { kind: 'none' }),
          getSummaries: jest.fn().mockResolvedValue([spokane]),
        });
        const res = await service.search({
          headers,
          query: dto({ query: 'i want to die spokane' }),
        });
        return res.clarification.questions.find((q) => q.kind === 'emergency');
      };
      const without = await ask(false);
      expect(without).toBeDefined();
      expect(await ask(true)).toEqual(without);
    });

    it('pins use the same resolution and the same effective query', async () => {
      const town = typed(apply);
      const { service, searchPins } = build({ typedTown: town });
      await service.pins({
        headers,
        query: dto({ query: 'food bank spokane', coords: [-120, 47] }),
      });
      expect(town.resolve).toHaveBeenCalledTimes(1);
      const query = searchPins.mock.calls[0][0].query;
      expect(query.region).toEqual(['place:5367000']);
      expect(query.coords).toBeUndefined();
      expect(query).not.toHaveProperty('town');
    });

    it('pins offer instead of applying the town on an emergency query', async () => {
      const { service, searchPins } = build({
        typedTown: typed(apply),
        classify: jest.fn().mockResolvedValue(
          okResult(
            {},
            {
              signals: {
                needs: { status: 'ok', scores: {} },
                emergency: { status: 'ok', score: 0.9, floor_hit: false },
              },
            },
          ),
        ),
      });
      await service.pins({
        headers,
        query: dto({ query: 'food bank spokane', coords: [-120, 47] }),
      });
      const query = searchPins.mock.calls[0][0].query;
      expect(query.region).toBeUndefined();
      expect(query.coords).toEqual([-120, 47]);
    });

    it('pins do not use the typed town with town=off', async () => {
      const town = typed(apply);
      const optOut = build({ typedTown: town });
      await optOut.service.pins({
        headers,
        query: dto({ query: 'food spokane', town: 'off' }),
      });
      expect(optOut.searchPins.mock.calls[0][0].query.region).toBeUndefined();
    });

    it('pins are not storable after a failed lookup', async () => {
      const failing = {
        resolve: jest.fn().mockImplementation(async () => {
          noteDegraded();
          return { kind: 'none', failed: true };
        }),
      };
      const { service } = build({ typedTown: failing });
      const res = await service.pins({
        headers,
        query: dto({ query: 'food spokane' }),
      });
      expect(isMarkedNotStorable(res)).toBe(true);
    });
  });
});

describe('V2SearchService weak match with no pick', () => {
  const quiet = { keyword_top: 0.4, vector_top: 0.3 };
  const named = (id: string) => ({ _id: id, _score: null, _source: {} });
  const pageOf = (hits: unknown[], extra: Record<string, unknown> = {}) =>
    ({
      search: {
        took: 1,
        timed_out: false,
        _shards: {},
        hits: { total: { value: hits.length, relation: 'eq' }, hits },
      },
      facets: [],
      ...extra,
    }) as unknown as SearchResponse;
  const firstPage = (hits: unknown[]) => pageOf(hits, { judges: quiet });
  const classifyWith = (emergency?: number) =>
    jest.fn().mockResolvedValue(
      okResult(
        { 'N-FOD': 0.1 },
        emergency === undefined
          ? undefined
          : {
              signals: {
                needs: { status: 'ok', scores: { 'N-FOD': 0.1 } },
                emergency: { status: 'ok', score: emergency, floor_hit: false },
              },
            },
      ),
    );
  const counts = pageOf([named('a'), named('b'), named('c')], {
    totalCounted: true,
    needCounts: { 'N-HOU': 4, 'N-FOD': 2 },
  });

  const scenario = (opts: {
    first: SearchResponse;
    emergency?: number;
    over?: Partial<V2SearchQueryDto>;
  }) => {
    const search = jest.fn(
      (call: { query: { query: string }; crisisPins?: unknown }) => {
        if (call.crisisPins) return Promise.resolve(firstPage([]));
        return Promise.resolve(call.query.query === '' ? counts : opts.first);
      },
    );
    const { service } = build({
      classify: classifyWith(opts.emergency),
      search: search as unknown as jest.Mock,
    });
    const result = service.search({
      headers,
      query: dto({ query: 'dacare', ...opts.over }),
    });
    const textCallsOf = () =>
      search.mock.calls
        .map((c) => c[0] as any)
        .filter((c) => c.query.query !== '');
    return { search, result, textCallsOf };
  };

  it('weak, no hits: no second text search', async () => {
    const { result, textCallsOf } = scenario({ first: firstPage([]) });
    const res = await result;
    expect(textCallsOf()).toHaveLength(1);
    expect(res.weak_match).toBe(true);
    expect(res.search.hits.hits).toEqual([]);
  });

  it('the no_match question counts options from the text-free call', async () => {
    const { result } = scenario({ first: firstPage([named('x')]) });
    const q = (await result).clarification.questions[0];
    expect(
      q.options.slice(0, 3).map((o) => [o.value, o.results_count]),
    ).toEqual([
      ['N-HOU', 4],
      ['N-FOD', 2],
      ['N-MON', 0],
    ]);
  });

  it('nonsense with no pick: zero results, the question and the 211 note', async () => {
    const { result, textCallsOf } = scenario({
      first: firstPage([named('a'), named('b')]),
    });
    const res = await result;
    expect(textCallsOf()).toHaveLength(1);
    expect(res.search.hits.hits).toEqual([]);
    expect(res.clarification.questions.map(questionKey)).toEqual(['no_match']);
    expect(res.clarification.phone_line?.number).toBe('211');
  });

  it.each(['auto', 'never'] as const)(
    'soft band, clarify=%s, no crisis service to show: no results, the emergency hotlines and 211 stay',
    async (clarify) => {
      const { result } = scenario({
        first: firstPage([named('x')]),
        emergency: 0.3,
        over: { clarify } as never,
      });
      const res = await result;
      expect(res.search.hits.hits).toEqual([]);
      expect(res.clarification.phone_line?.number).toBe('211');
      expect(res.clarification.questions.map(questionKey)).toContain(
        'emergency',
      );
    },
  );

  it('caller urgency U-0: not weak, one text search, hits kept', async () => {
    const { result, textCallsOf } = scenario({
      first: firstPage([named('a')]),
      over: { urgency: 'U-0' } as never,
    });
    const res = await result;
    expect(res.weak_match).toBe(false);
    expect(textCallsOf()).toHaveLength(1);
  });

  it('popup band: not weak, one text search, hits kept', async () => {
    const { result, textCallsOf } = scenario({
      first: firstPage([named('a')]),
      emergency: 0.9,
    });
    const res = await result;
    expect(res.weak_match).toBe(false);
    expect(textCallsOf()).toHaveLength(1);
  });

  it('caller sent needs: unchanged, no second text search', async () => {
    const { result, textCallsOf } = scenario({
      first: firstPage([named('a')]),
      over: { needs: ['N-FOD'] } as never,
    });
    await result;
    expect(textCallsOf().length).toBeLessThanOrEqual(2);
    expect(
      textCallsOf().filter((c) => c.query.relevance_cutoff === 'off'),
    ).toHaveLength(0);
  });
});

describe('V2SearchService group_by', () => {
  const facets = [
    {
      key: 'languages',
      name: { en: 'Languages', locale: 'Languages' },
      values: [{ en: 'Spanish', locale: 'Spanish', doc_count: 2 }],
    },
  ];
  const grouped = (over: Record<string, unknown> = {}) =>
    ({
      ...hybridResponse({ value: 3 }),
      facets,
      needCounts: { 'N-FOD': 2, 'N-HOU': 1 },
      groupedBy: 'service',
      ...over,
    }) as unknown as SearchResponse;
  const foodClassify = () =>
    jest.fn().mockResolvedValue(okResult({ 'N-FOD': 0.9, 'N-HOU': 0.8 }));

  it('sends group_by to searchHybrid as groupBy and keeps it out of the v1 query', async () => {
    const { service, searchHybrid } = build({
      search: jest.fn().mockResolvedValue(grouped()),
    });
    await service.search({
      headers,
      query: dto({ query: 'food', group_by: 'service' }),
    });
    const arg = searchHybrid.mock.calls[0][0];
    expect(arg.groupBy).toBe('service');
    expect(arg.query).not.toHaveProperty('group_by');
  });

  it('sends followers_per_service to searchHybrid as followersPerService and keeps it out of the v1 query', async () => {
    const { service, searchHybrid } = build({
      search: jest.fn().mockResolvedValue(grouped()),
    });
    await service.search({
      headers,
      query: dto({ query: 'food', followers_per_service: 0 } as never),
    });
    const arg = searchHybrid.mock.calls[0][0];
    expect(arg.followersPerService).toBe(0);
    expect(arg.query).not.toHaveProperty('followers_per_service');
  });

  it('asks searchHybrid for pins with include_pins=true and returns them, not marking the answer', async () => {
    const pins = [{ id: 'a', lat: 1, lng: 2, needs: ['N-FOD'] }];
    const { service, searchHybrid } = build({
      search: jest.fn().mockResolvedValue({ ...grouped(), pins }),
    });
    const response = await service.search({
      headers,
      query: dto({ query: 'food', include_pins: 'true' } as never),
    });
    const arg = searchHybrid.mock.calls[0][0];
    expect(arg.withPins).toBe(true);
    expect(arg.query).not.toHaveProperty('include_pins');
    expect(response.pins).toEqual(pins);
  });

  it('sends no pins and does not ask for them by default', async () => {
    const { service, searchHybrid } = build({
      search: jest.fn().mockResolvedValue(grouped()),
    });
    const response = await service.search({
      headers,
      query: dto({ query: 'food' }),
    });
    expect(searchHybrid.mock.calls[0][0]).not.toHaveProperty('withPins');
    expect(response).not.toHaveProperty('pins');
  });

  it('does not store the answer when the pin read failed', async () => {
    const { service } = build({
      search: jest
        .fn()
        .mockResolvedValue({ ...grouped(), pinsFailed: true as const }),
    });
    const response = await service.search({
      headers,
      query: dto({ query: 'food', include_pins: 'true' } as never),
    });
    expect(response).not.toHaveProperty('pinsFailed');
    expect(isMarkedNotStorable(response)).toBe(true);
  });

  it('leaves followersPerService out of searchHybrid when the caller sends none', async () => {
    const { service, searchHybrid } = build({
      search: jest.fn().mockResolvedValue(grouped()),
    });
    await service.search({ headers, query: dto({ query: 'food' }) });
    expect(searchHybrid.mock.calls[0][0]).not.toHaveProperty(
      'followersPerService',
    );
  });

  it('sends group_by to the pins search as groupBy', async () => {
    const { service, searchPins } = build({});
    await service.pins({
      headers,
      query: dto({ query: 'food', group_by: 'service' }),
    });
    expect(searchPins.mock.calls[0][0].groupBy).toBe('service');
    expect(searchPins.mock.calls[0][0].query).not.toHaveProperty('group_by');
  });

  it('defaults to service and echoes service when the search folded', async () => {
    const { service, searchHybrid } = build({
      search: jest.fn().mockResolvedValue(grouped()),
    });
    const res = await service.search({
      headers,
      query: dto({ query: 'food' }),
    });
    expect(searchHybrid.mock.calls[0][0].groupBy).toBe('service');
    expect(res.grouped_by).toBe('service');
    expect(res).not.toHaveProperty('groupedBy');
  });

  it('group_by=location sends location and echoes location', async () => {
    const { service, searchHybrid } = build({});
    const res = await service.search({
      headers,
      query: dto({ query: 'food', group_by: 'location' }),
    });
    expect(searchHybrid.mock.calls[0][0].groupBy).toBe('location');
    expect(res.grouped_by).toBe('location');
  });

  it('echoes service when the search grouped, with the grouped total, facets and need counts', async () => {
    const { service } = build({
      classify: foodClassify(),
      search: jest.fn().mockResolvedValue(grouped()),
    });
    const res = await service.search({
      headers,
      query: dto({ query: 'food', group_by: 'service' }),
    });
    expect(res.grouped_by).toBe('service');
    expect(res.search.hits.total).toEqual({ value: 3 });
    expect(res.facets).toEqual(facets);
    expect(res).not.toHaveProperty('groupedBy');
    expect(res).not.toHaveProperty('needCounts');
  });

  it('echoes location when group_by=service was asked but the search did not group', async () => {
    const { service } = build({
      search: jest.fn().mockResolvedValue(grouped({ groupedBy: undefined })),
    });
    const res = await service.search({
      headers,
      query: dto({ query: 'food', group_by: 'service' }),
    });
    expect(res.grouped_by).toBe('location');
  });

  it('clarify results_count come from the grouped need counts', async () => {
    const { service } = build({
      classify: foodClassify(),
      search: jest.fn().mockResolvedValue(grouped()),
    });
    const res = await service.search({
      headers,
      query: dto({ query: 'food', group_by: 'service' }),
    });
    const counts = res.clarification.questions
      .filter((q) => q.type !== 'urgency')
      .flatMap((q) => q.options)
      .filter((o) => o.results_count !== undefined)
      .map((o) => [o.value, o.results_count]);
    expect(res.grouped_by).toBe('service');
    for (const [value, count] of counts) {
      expect(count).toBe({ 'N-FOD': 2, 'N-HOU': 1 }[value as string] ?? 0);
    }
  });

  it('the urgency question options are not counted (null, never 0) on a grouped search', async () => {
    const { service } = build({
      classify: foodClassify(),
      search: jest.fn().mockResolvedValue(grouped()),
    });
    const res = await service.search({
      headers,
      query: dto({ query: 'food', group_by: 'service' }),
    });
    const urgency = res.clarification.questions.find(
      (q) => q.type === 'urgency',
    );
    expect(urgency).toBeDefined();
    for (const o of urgency!.options) expect(o.results_count).toBeNull();
  });

  it('a weak match with no pick returns location: no hits, counts count locations', async () => {
    const weak = jest.fn().mockResolvedValue(okResult({ 'N-FOD': 0.1 }));
    const search = jest
      .fn()
      .mockResolvedValueOnce(
        grouped({ judges: { keyword_top: 0.4, vector_top: 0.3 } }),
      )
      .mockResolvedValueOnce({
        ...hybridResponse({ value: 40 }),
        needCounts: { 'N-FOD': 10 },
      });
    const { service } = build({ classify: weak, search });
    const res = await service.search({
      headers,
      query: dto({ query: 'blorptastic zzz', group_by: 'service' }),
    });
    expect(res.weak_match).toBe(true);
    expect(res.grouped_by).toBe('location');
    expect(res.search.hits.hits).toEqual([]);
  });
});

describe('V2SearchService spelling correction', () => {
  const spelling = { homless: 'homeless' };
  const textsOf = (classify: jest.Mock) => classify.mock.calls.map((c) => c[0]);
  const searchedOf = (searchHybrid: jest.Mock) =>
    searchHybrid.mock.calls[0][0].query.query;

  it('classifies and searches the corrected text and says so', async () => {
    const { service, classify, searchHybrid } = build({ spelling });
    const res = await service.search({
      headers,
      query: dto({ query: 'homless' }),
    });
    expect(textsOf(classify)).toEqual(['homless', 'homeless']);
    expect(searchedOf(searchHybrid)).toBe('homeless');
    expect(searchHybrid.mock.calls[0][0].early).toBeUndefined();
    expect(res.corrected_query).toBe('homeless');
    expect(res.intent.query).toBe('homless');
  });

  it('leaves a text with no correction as today', async () => {
    const { service, classify, searchHybrid } = build({});
    const res = await service.search({
      headers,
      query: dto({ query: 'food' }),
    });
    expect(classify).toHaveBeenCalledTimes(1);
    expect(searchedOf(searchHybrid)).toBe('food');
    expect(res).not.toHaveProperty('corrected_query');
  });

  it('searches the typed words when autocorrect is off', async () => {
    const { service, searchHybrid } = build({ spelling });
    const res = await service.search({
      headers,
      query: dto({ query: 'homless', autocorrect: 'off' }),
    });
    expect(searchedOf(searchHybrid)).toBe('homless');
    expect(res).not.toHaveProperty('corrected_query');
  });

  it('keeps the typed classify result when the second classify fails', async () => {
    const classify = jest
      .fn()
      .mockResolvedValueOnce(okResult({}, { modelVersion: 'typed' }))
      .mockResolvedValueOnce(errorResult());
    const { service } = build({ classify, spelling });
    const res = await service.search({
      headers,
      query: dto({ query: 'homless' }),
    });
    expect(res.model_version).toBe('typed');
    expect(res.corrected_query).toBe('homeless');
  });

  it('never lowers the danger the typed text showed', async () => {
    const danger = okResult({});
    danger.signals.emergency = { status: 'ok', score: 0.99, floor_hit: true };
    const classify = jest
      .fn()
      .mockResolvedValueOnce(danger)
      .mockResolvedValueOnce(okResult({}));
    const { service } = build({ classify, spelling });
    const res = await service.search({
      headers,
      query: dto({ query: 'homless' }),
    });
    expect(res.clarification.questions.map((q) => q.type)).toContain(
      'emergency',
    );
  });
});

describe('V2SearchService need tabs (tabs=need)', () => {
  const page = (name: string, total = 1) =>
    ({
      ...hybridResponse({ value: total }),
      search: {
        took: 1,
        timed_out: false,
        _shards: {},
        hits: {
          total: { value: total },
          hits: [{ _source: { name, organization: { name: 'An Org' } } }],
        },
      },
    }) as unknown as SearchResponse;
  const classify = () =>
    jest.fn().mockResolvedValue(okResult({ 'N-FOD': 0.9, 'N-HOU': 0.8 }));
  const tabCalls = (searchHybrid: jest.Mock) =>
    searchHybrid.mock.calls.slice(1).map((c) => c[0]);

  it('a weak match with no pick sends no tab call and no need_tabs', async () => {
    const weak = jest.fn().mockResolvedValue(okResult({ 'N-FOD': 0.1 }));
    const search = jest.fn().mockResolvedValue({
      ...hybridResponse({ value: 3 }),
      judges: { keyword_top: 0.4, vector_top: 0.3 },
    });
    const { service, searchHybrid } = build({ classify: weak, search });
    const res = await service.search({
      headers,
      query: dto({ query: 'blorptastic zzz', tabs: 'need' } as never),
    });
    expect(res.weak_match).toBe(true);
    expect(tabCalls(searchHybrid).filter((c) => c.memberNeeds)).toHaveLength(0);
    expect(res).not.toHaveProperty('need_tabs');
  });

  it('sends no tab call and no need_tabs without tabs=need', async () => {
    const { service, searchHybrid } = build({
      classify: classify(),
      search: jest.fn().mockResolvedValue(page('all')),
    });
    const response = await service.search({
      headers,
      query: dto({ query: 'food', needs: ['N-FOD', 'N-HOU'] } as never),
    });
    expect(searchHybrid).toHaveBeenCalledTimes(1);
    expect(response).not.toHaveProperty('need_tabs');
  });

  it('runs one more search per area and one for every area, each with its own need list', async () => {
    const { service, searchHybrid } = build({
      classify: classify(),
      search: jest.fn().mockResolvedValue(page('x', 4)),
    });
    const response = await service.search({
      headers,
      query: dto({
        query: 'food',
        needs: ['N-FOD', 'N-HOU-02'],
        tabs: 'need',
      } as never),
    });
    const calls = tabCalls(searchHybrid);
    expect(calls).toHaveLength(3);
    const every = calls[0];
    expect(every.memberNeeds).toEqual([['N-FOD'], ['N-HOU-02']]);
    const food = calls[1];
    expect(food.memberNeeds).toEqual([['N-FOD']]);
    expect(food.memberStrong).toBe(true);
    expect(food.memberStrong).toBe(true);
    expect(food.selectedNeeds).toEqual(['N-FOD']);
    expect(food.needScores.map((n: { code: string }) => n.code)).toEqual([
      'N-FOD',
    ]);
    const mainEarly = searchHybrid.mock.calls[0][0].early;
    for (const call of calls) {
      expect(call.early).toBe(mainEarly);
      expect(call.withPins).toBe(false);
      expect(call.countCodes).toBeUndefined();
      expect(call.query).not.toHaveProperty('tabs');
    }
    expect(searchHybrid.mock.calls[0][0]).not.toHaveProperty('memberNeeds');
    expect(searchHybrid.mock.calls[0][0]).not.toHaveProperty('memberStrong');
    expect(searchHybrid.mock.calls[0][0]).not.toHaveProperty('memberStrong');
    expect(response.need_tabs?.map((t) => [t.key, t.default])).toEqual([
      ['all_results', false],
      ['all_needs', true],
      ['N-FOD', false],
      ['N-HOU', false],
    ]);
    expect(response.need_tabs?.map((t) => t.areas)).toEqual([
      [],
      ['N-FOD', 'N-HOU'],
      ['N-FOD'],
      ['N-HOU'],
    ]);
    expect(response.need_tabs?.[2].count).toBe(4);
  });

  it('sends every card of every tab once in hits.hits and lists each tab by ids', async () => {
    const cards = (...ids: [string, string[]][]) =>
      ({
        ...hybridResponse({ value: ids.length }),
        search: {
          took: 1,
          timed_out: false,
          _shards: {},
          hits: {
            total: { value: ids.length },
            hits: ids.map(([_id, matched_needs]) => ({
              _id,
              matched_needs,
              _source: { name: _id, organization: { name: 'An Org' } },
            })),
          },
        },
      }) as unknown as SearchResponse;
    const search = jest
      .fn()
      .mockResolvedValueOnce(cards(['both', ['N-FOD', 'N-HOU']], ['main', []]))
      .mockResolvedValueOnce(cards(['both', ['N-FOD', 'N-HOU']]))
      .mockResolvedValueOnce(cards(['food', ['N-FOD']], ['both', ['N-FOD']]))
      .mockResolvedValueOnce(cards(['food', ['N-HOU']], ['home', ['N-HOU']]));
    const { service } = build({ classify: classify(), search });
    const response = await service.search({
      headers,
      query: dto({
        query: 'food',
        needs: ['N-FOD', 'N-HOU'],
        tabs: 'need',
      } as never),
    });
    expect(response.need_tabs?.map((t) => [t.key, t.ids])).toEqual([
      ['all_results', ['both', 'main']],
      ['all_needs', ['both']],
      ['N-FOD', ['food', 'both']],
      ['N-HOU', ['food', 'home']],
    ]);
    expect(
      response.search.hits.hits.map((h) => [h._id, h.matched_needs]),
    ).toEqual([
      ['both', ['N-FOD', 'N-HOU']],
      ['main', []],
      ['food', ['N-FOD', 'N-HOU']],
      ['home', ['N-HOU']],
    ]);
  });

  it('asks for one shared batch of the main and tab searches', async () => {
    const { service, searchHybrid, createTabBatch } = build({
      classify: classify(),
      search: jest.fn().mockResolvedValue(page('x', 4)),
    });
    createTabBatch.mockReturnValue({ id: 'batch' });
    await service.search({
      headers,
      query: dto({
        query: 'food',
        needs: ['N-FOD', 'N-HOU'],
        tabs: 'need',
      } as never),
    });
    expect(createTabBatch).toHaveBeenCalledWith(4);
    expect(searchHybrid.mock.calls.map((c) => c[0].batch.seat)).toEqual([
      0, 1, 2, 3,
    ]);
  });

  it('counts a tab in services: a folded follower adds an id, not a count', async () => {
    const folded = {
      ...page('x'),
      serviceTotal: 1,
      search: {
        took: 1,
        timed_out: false,
        _shards: {},
        hits: {
          total: { value: 2 },
          hits: ['lead', 'follower'].map((_id) => ({
            _id,
            group_key: 'g',
            _source: { name: _id, organization: { name: 'An Org' } },
          })),
        },
      },
    } as unknown as SearchResponse;
    const { service } = build({
      classify: classify(),
      search: jest.fn().mockResolvedValue(folded),
    });
    const response = await service.search({
      headers,
      query: dto({ query: 'food', needs: ['N-FOD'], tabs: 'need' } as never),
    });
    expect(response.need_tabs?.[1]).toMatchObject({
      key: 'N-FOD',
      count: 1,
      ids: ['lead', 'follower'],
    });
  });

  it('need_tab reads one tab only and pages inside it', async () => {
    const { service, searchHybrid } = build({
      classify: classify(),
      search: jest.fn().mockResolvedValue(page('x', 40)),
    });
    const response = await service.search({
      headers,
      query: dto({
        query: 'food',
        needs: ['N-FOD', 'N-HOU-02'],
        need_tab: 'N-HOU',
        page: 2,
      } as never),
    });
    const calls = tabCalls(searchHybrid);
    expect(calls).toHaveLength(1);
    expect(calls[0].memberNeeds).toEqual([['N-HOU-02']]);
    expect(calls[0].memberStrong).toBe(true);
    expect(calls[0].query.page).toBe(2);
    expect(response.need_tabs?.map((t) => t.key)).toEqual(['N-HOU']);
    expect(response.need_tabs?.[0].count).toBe(40);
  });

  it('need_tab=all_results makes no tab call and returns the all count', async () => {
    const { service, searchHybrid } = build({
      classify: classify(),
      search: jest.fn().mockResolvedValue(page('x', 4)),
    });
    const response = await service.search({
      headers,
      query: dto({
        query: 'food',
        needs: ['N-FOD', 'N-HOU-02'],
        need_tab: 'all_results',
      } as never),
    });
    expect(tabCalls(searchHybrid)).toHaveLength(0);
    expect(response.need_tabs?.map((t) => t.key)).toEqual(['all_results']);
  });

  it('need_tab with a key that names no tab returns no need_tabs', async () => {
    const { service } = build({
      classify: classify(),
      search: jest.fn().mockResolvedValue(page('x', 4)),
    });
    const response = await service.search({
      headers,
      query: dto({
        query: 'food',
        needs: ['N-FOD', 'N-HOU-02'],
        need_tab: 'N-WRK',
      } as never),
    });
    expect(response).not.toHaveProperty('need_tabs');
  });

  it('one picked area: one area tab that covers all picks', async () => {
    const { service, searchHybrid } = build({
      classify: classify(),
      search: jest.fn().mockResolvedValue(page('x')),
    });
    const response = await service.search({
      headers,
      query: dto({ query: 'food', needs: ['N-FOD'], tabs: 'need' } as never),
    });
    expect(searchHybrid).toHaveBeenCalledTimes(2);
    expect(response.need_tabs?.map((t) => [t.key, t.default])).toEqual([
      ['all_results', true],
      ['N-FOD', false],
    ]);
  });

  it('keeps a tab with a total and an empty page (page 2 past the last hit)', async () => {
    const past = page('x', 40);
    (past.search.hits.hits as unknown[]).length = 0;
    const search = jest
      .fn()
      .mockResolvedValueOnce(page('all', 40))
      .mockResolvedValue(past);
    const { service } = build({ classify: classify(), search });
    const response = await service.search({
      headers,
      query: dto({
        query: 'food',
        needs: ['N-FOD', 'N-HOU'],
        tabs: 'need',
        page: 2,
      } as never),
    });
    expect(response.need_tabs?.map((t) => [t.key, t.count])).toEqual([
      ['all_results', 40],
      ['all_needs', 40],
      ['N-FOD', 40],
      ['N-HOU', 40],
    ]);
    expect(response.need_tabs?.[2].ids).toEqual([]);
  });

  it('starts the tab searches before the main search returns', async () => {
    let release: (value: SearchResponse) => void = () => undefined;
    const main = new Promise<SearchResponse>((resolve) => {
      release = resolve;
    });
    const search = jest
      .fn()
      .mockReturnValueOnce(main)
      .mockResolvedValue(page('x', 4));
    const { service, searchHybrid } = build({ classify: classify(), search });
    const running = service.search({
      headers,
      query: dto({
        query: 'food',
        needs: ['N-FOD', 'N-HOU'],
        tabs: 'need',
      } as never),
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(searchHybrid).toHaveBeenCalledTimes(4);
    release(page('all', 9));
    const response = await running;
    expect(response.need_tabs?.[0]).toMatchObject({
      key: 'all_results',
      count: 9,
    });
  });

  it('each tab carries the filter counts of its own list', async () => {
    const counted = (name: string) => ({
      ...page(name),
      facets: [{ key: name, values: [] }],
    });
    const search = jest
      .fn()
      .mockResolvedValueOnce(counted('all'))
      .mockResolvedValueOnce(counted('both'))
      .mockResolvedValueOnce(counted('food'))
      .mockResolvedValue(counted('housing'));
    const { service } = build({ classify: classify(), search });
    const response = await service.search({
      headers,
      query: dto({
        query: 'food',
        needs: ['N-FOD', 'N-HOU'],
        tabs: 'need',
      } as never),
    });
    expect(response.need_tabs?.map((t) => t.facets[0].key)).toEqual([
      'all',
      'both',
      'food',
      'housing',
    ]);
  });

  it('leaves out a tab with no service', async () => {
    const empty = page('x', 0);
    (empty.search.hits.hits as unknown[]).length = 0;
    const search = jest
      .fn()
      .mockResolvedValueOnce(page('all'))
      .mockResolvedValueOnce(empty)
      .mockResolvedValue(page('x'));
    const { service } = build({ classify: classify(), search });
    const response = await service.search({
      headers,
      query: dto({
        query: 'food',
        needs: ['N-FOD', 'N-HOU'],
        tabs: 'need',
      } as never),
    });
    expect(response.need_tabs?.map((t) => [t.key, t.default])).toEqual([
      ['all_results', true],
      ['N-FOD', false],
      ['N-HOU', false],
    ]);
    expect(response.need_tabs_failed).toBeUndefined();
  });

  it('a tab whose total cannot be read is a failed tab, never a tab with no count', async () => {
    const search = jest
      .fn()
      .mockResolvedValueOnce(page('all'))
      .mockResolvedValueOnce({ ...page('x'), totalCounted: false })
      .mockResolvedValue(page('x'));
    const { service } = build({ classify: classify(), search });
    const response = await service.search({
      headers,
      query: dto({
        query: 'food',
        needs: ['N-FOD', 'N-HOU'],
        tabs: 'need',
      } as never),
    });
    expect(response.need_tabs?.every((t) => t.count !== null)).toBe(true);
    expect(response.need_tabs_failed).toBe(true);
    expect(isMarkedNotStorable(response)).toBe(true);
  });

  it('a tab whose need list failed is a failed tab, never an empty one', async () => {
    const empty = page('x', 0);
    (empty.search.hits.hits as unknown[]).length = 0;
    const search = jest
      .fn()
      .mockResolvedValueOnce(page('all'))
      .mockResolvedValueOnce({ ...empty, needListFailed: true })
      .mockResolvedValue(page('x'));
    const { service } = build({ classify: classify(), search });
    const response = await service.search({
      headers,
      query: dto({
        query: 'food',
        needs: ['N-FOD', 'N-HOU'],
        tabs: 'need',
      } as never),
    });
    expect(response.need_tabs_failed).toBe(true);
    expect(isMarkedNotStorable(response)).toBe(true);
  });

  describe('partial_results flag from need tabs', () => {
    const tabQuery = () =>
      dto({
        query: 'food',
        needs: ['N-FOD', 'N-HOU'],
        tabs: 'need',
      } as never);
    const run = async (second: unknown) => {
      const search = jest
        .fn()
        .mockResolvedValueOnce(page('all'))
        .mockImplementationOnce(() =>
          second instanceof Error
            ? Promise.reject(second)
            : Promise.resolve(second),
        )
        .mockResolvedValue(page('x'));
      const { service } = build({ classify: classify(), search });
      return service.search({ headers, query: tabQuery() });
    };

    it('a rejected tab read is a failed tab, not a cut-short page', async () => {
      const response = await run(new Error('es down'));
      expect(response.need_tabs_failed).toBe(true);
      expect((response as { partial?: true }).partial).toBeUndefined();
    });

    it('a tab read that Elasticsearch cut short is a failed tab too', async () => {
      const cut = page('x');
      cut.search.timed_out = true;
      const response = await run(cut);
      expect(response.need_tabs_failed).toBe(true);
      expect((response as { partial?: true }).partial).toBeUndefined();
    });

    it('a tab whose need list failed is a failed tab, not a cut-short page', async () => {
      const empty = page('x', 0);
      (empty.search.hits.hits as unknown[]).length = 0;
      const response = await run({ ...empty, needListFailed: true });
      expect(response.need_tabs_failed).toBe(true);
      expect((response as { partial?: true }).partial).toBeUndefined();
    });

    it('a failed read of the one asked tab is a cut list: partial, then 503', async () => {
      const search = () =>
        jest
          .fn()
          .mockResolvedValueOnce(page('all'))
          .mockRejectedValue(new Error('es down'));
      const ask = (pageNumber: number) =>
        build({ classify: classify(), search: search() }).service.search({
          headers,
          query: dto({
            query: 'food',
            needs: ['N-FOD', 'N-HOU'],
            need_tab: 'N-HOU',
            page: pageNumber,
          } as never),
        });
      expect(await ask(1)).toHaveProperty('partial', true);
      await expect(ask(2)).rejects.toThrow(PAGE_NOT_READ_TEXT);
    });

    it('all tabs fulfilled sets neither flag', async () => {
      const response = await run(page('x'));
      expect(response.need_tabs_failed).toBeUndefined();
      expect((response as { partial?: true }).partial).toBeUndefined();
    });
  });

  it('drops a failed tab and does not store the answer', async () => {
    const search = jest
      .fn()
      .mockResolvedValueOnce(page('all'))
      .mockRejectedValueOnce(new Error('es down'))
      .mockResolvedValue(page('x'));
    const { service } = build({ classify: classify(), search });
    const response = await service.search({
      headers,
      query: dto({
        query: 'food',
        needs: ['N-FOD', 'N-HOU'],
        tabs: 'need',
      } as never),
    });
    expect(response.need_tabs?.map((t) => t.key)).toEqual([
      'all_results',
      'N-FOD',
      'N-HOU',
    ]);
    expect(response.need_tabs_failed).toBe(true);
    expect(isMarkedNotStorable(response)).toBe(true);
  });
});

describe('V2SearchService need tabs: which tab opens', () => {
  const page = (total: number) =>
    ({
      ...hybridResponse({ value: total }),
      search: {
        took: 1,
        timed_out: false,
        _shards: {},
        hits: {
          total: { value: total },
          hits: total > 0 ? [{ _id: 'a', _source: { name: 'A' } }] : [],
        },
      },
    }) as unknown as SearchResponse;

  const opened = async (
    guesses: Record<string, number>,
    answers: Record<string, string | string[]>,
    search = jest.fn().mockResolvedValue(page(4)),
  ) => {
    const { service } = build({
      classify: jest.fn().mockResolvedValue(okResult(guesses)),
      search,
    });
    const response = await service.search({
      headers,
      query: dto({ query: 'food and rent', tabs: 'need', ...answers } as never),
    });
    return response.need_tabs?.filter((t) => t.default).map((t) => t.key);
  };

  const foodAndRent = { 'N-FOD': 0.93, 'N-HOU': 0.99 };

  it.each([
    ['a pick in one of two likely areas', foodAndRent, ['N-FOD-01']],
    [
      'a pick in one of rent and depression',
      { 'N-HOU': 0.99, 'N-MHS': 0.9 },
      ['N-MHS-01'],
    ],
  ])('stays on All results for %s', async (_, guesses, needs) => {
    expect(await opened(guesses, { needs })).toEqual(['all_results']);
  });

  it('stays on All results while the other area is only skipped', async () => {
    expect(
      await opened(foodAndRent, {
        needs: ['N-FOD-01'],
        unanswered: ['N-HOU-02'],
      }),
    ).toEqual(['all_results']);
  });

  it.each([
    ['area', 'not_needed', 'N-HOU'],
    ['kind inside the area', 'not_needed', 'N-HOU-02'],
  ])(
    'opens the picked area once the other %s is denied (%s %s)',
    async (_, parameter, code) => {
      expect(
        await opened(foodAndRent, {
          needs: ['N-FOD-01'],
          [parameter]: [code],
        }),
      ).toEqual(['N-FOD']);
    },
  );

  it('opens the only likely area after one pick', async () => {
    expect(await opened({ 'N-FOD': 0.93 }, { needs: ['N-FOD-01'] })).toEqual([
      'N-FOD',
    ]);
  });

  it('a read of one need tab keeps that tab as the default while another area is unanswered', async () => {
    expect(
      await opened(foodAndRent, { needs: ['N-FOD-01'], need_tab: 'N-FOD' }),
    ).toEqual(['N-FOD']);
  });

  it('opens Matches all needs when both areas are picked and share a service', async () => {
    expect(
      await opened(foodAndRent, { needs: ['N-FOD-01', 'N-HOU-02'] }),
    ).toEqual(['all_needs']);
  });

  it('stays on All results when both areas are picked but share no service', async () => {
    const search = jest
      .fn()
      .mockImplementation((call) =>
        Promise.resolve(page(call.memberNeeds?.length === 2 ? 0 : 4)),
      );
    expect(
      await opened(foodAndRent, { needs: ['N-FOD-01', 'N-HOU-02'] }, search),
    ).toEqual(['all_results']);
  });

  it('waits for a third likely area before Matches all needs', async () => {
    expect(
      await opened(
        { ...foodAndRent, 'N-MHS': 0.9 },
        { needs: ['N-FOD-01', 'N-HOU-02'] },
      ),
    ).toEqual(['all_results']);
  });
});

describe('V2SearchService: what may be stored', () => {
  const FOUND = hybridResponse();
  const answerWith = async (
    found: object,
    town: object = { kind: 'none' },
    over: Partial<V2SearchQueryDto> = {},
  ) => {
    const writeListOrder = jest.fn().mockResolvedValue(undefined);
    const { service } = build({
      search: jest.fn().mockResolvedValue({ ...FOUND, ...found }),
      typedTown: { resolve: jest.fn().mockResolvedValue(town) },
      answerCache: {
        read: jest.fn().mockResolvedValue(undefined),
        write: jest.fn().mockResolvedValue(undefined),
        readListOrder: jest.fn().mockResolvedValue(undefined),
        writeListOrder,
      } as unknown as V2AnswerCache,
    });
    const answer = await service.search({
      headers,
      query: dto({ query: 'i need food', clarify: 'never', ...over }),
    });
    return { stored: !isMarkedNotStorable(answer), writeListOrder };
  };
  const heard = { nameClaim: { status: 'ok', org_ids: [], pins: [] } };

  it('an answer that read everything is stored', async () => {
    expect((await answerWith(heard)).stored).toBe(true);
  });

  it.each([
    ['the crisis services', { crisisPinsFailed: true }, undefined],
    ['the map pins', { pinsFailed: true }, undefined],
    ['the need counts', { needCountsFailed: true }, undefined],
    ['the typed town', {}, { kind: 'none', failed: true }],
  ])('an answer that lost %s is not stored', async (_name, lost, town) => {
    expect((await answerWith({ ...heard, ...lost }, town)).stored).toBe(false);
  });

  it('a list is kept, but not one that crisis services lead', async () => {
    const decided = { ...heard, decided: { order: [] } };
    const usual = await answerWith(decided);
    expect(usual.writeListOrder).toHaveBeenCalledTimes(1);
    const crisis = await answerWith(decided, undefined, { urgency: 'U-0' });
    expect(crisis.writeListOrder).not.toHaveBeenCalled();
  });
});
