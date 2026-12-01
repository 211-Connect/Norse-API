import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { InternalServerErrorException } from '@nestjs/common';
import { HybridSearchService } from './hybrid-search.service';
import { TenantConfigService } from '../cms-config/tenant-config.service';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { createMetricsServiceMock } from 'src/metrics/testing/metrics-service.mock';
import { MetricsService } from 'src/metrics/metrics.service';
import { queryEmbeddingCacheKey } from './internal/cache-key/query-embedding-cache-key';

const setAttribute = jest.fn();
jest.mock('src/common/tracing/with-span', () => ({
  withSpan: (_name: string, fn: (span: unknown) => unknown) =>
    fn({ setAttribute }),
}));

const REMOTE_URL = 'https://embed.example/embeddings';
const LOCAL_URL = 'http://tei.local/v1/embeddings';
const REMOTE_VEC = [1, 2, 3];
const LOCAL_VEC = [4, 5, 6];

const ok = (v: unknown) =>
  Promise.resolve({
    ok: true,
    json: () => Promise.resolve({ data: [{ embedding: v }] }),
  });
const status = (code: number) =>
  Promise.resolve({
    ok: false,
    status: code,
    text: () => Promise.resolve('nope'),
  });

describe('HybridSearchService local-first embedding', () => {
  let store: Map<string, unknown>;
  let sets: string[];
  let local: jest.Mock;
  let remote: jest.Mock;
  let fetchMock: jest.Mock;
  const realFetch = global.fetch;

  const build = async (env: Record<string, string> = {}) => {
    const module = await Test.createTestingModule({
      providers: [
        HybridSearchService,
        RequestCacheService,
        { provide: ElasticsearchService, useValue: {} },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) =>
              ({
                EMBEDDING_BASE_URL: 'https://embed.example',
                EMBEDDING_MODEL: 'model-x',
                RUNPOD_API_KEY: 'k',
                EMBEDDING_CACHE_ENABLED: 'false',
                ...env,
              })[key],
          },
        },
        { provide: TenantConfigService, useValue: {} },
        { provide: MetricsService, useValue: createMetricsServiceMock() },
        {
          provide: CACHE_MANAGER,
          useValue: {
            get: jest.fn((k: string) => Promise.resolve(store.get(k))),
            set: jest.fn((k: string, v: unknown) => {
              sets.push(k);
              store.set(k, v);
              return Promise.resolve();
            }),
            mset: jest.fn((list: any[]) => {
              list.forEach((e) => {
                sets.push(e.key);
                store.set(e.key, e.value);
              });
              return Promise.resolve();
            }),
          },
        },
      ],
    }).compile();
    return module.get(HybridSearchService);
  };
  const on = {
    EMBEDDING_LOCAL_BASE_URL: 'http://tei.local/v1',
    EMBEDDING_LOCAL_FIRST_ENABLED: 'true',
  };
  const urls = () => fetchMock.mock.calls.map((c) => c[0]);
  const callTo = (url: string) =>
    fetchMock.mock.calls.find((c) => c[0] === url);
  const winner = () =>
    setAttribute.mock.calls.find((c) => c[0] === 'hybrid.embed_winner')?.[1];
  const fallback = () =>
    setAttribute.mock.calls.find((c) => c[0] === 'hybrid.embed_fallback')?.[1];
  const flush = () => new Promise((r) => setTimeout(r, 60));

  beforeEach(() => {
    store = new Map();
    sets = [];
    setAttribute.mockClear();
    local = jest.fn(() => ok(LOCAL_VEC));
    remote = jest.fn(() => ok(REMOTE_VEC));
    fetchMock = jest.fn((url: string) =>
      url === LOCAL_URL ? local() : remote(),
    );
    global.fetch = fetchMock as any;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });

  const held = () => {
    const releases: Array<(r: Promise<unknown>) => void> = [];
    local.mockImplementation(
      () =>
        new Promise((resolve) => {
          releases.push((r) => resolve(r));
        }),
    );
    return releases;
  };
  const localCalls = () => urls().filter((u) => u === LOCAL_URL).length;
  const tick = () => new Promise((r) => setTimeout(r, 5));

  it('TEI answers: remote is never called', async () => {
    const service = await build(on);
    expect(await service.embedQuery('food bank', 'v2')).toEqual(LOCAL_VEC);
    expect(urls()).toEqual([LOCAL_URL]);
    expect(winner()).toBe('local');
    expect(fallback()).toBeUndefined();
    expect(callTo(LOCAL_URL)[1].headers.Authorization).toBeUndefined();
    expect(JSON.parse(callTo(LOCAL_URL)[1].body).model).toBe('BAAI/bge-m3');
  });

  it.each([
    ['rejects', () => Promise.reject(new Error('conn refused'))],
    ['returns 503', () => status(503)],
    ['returns an empty vector', () => ok([])],
  ])('TEI %s: remote answers after it', async (_n, impl) => {
    local.mockImplementation(impl);
    const service = await build(on);
    expect(await service.embedQuery('food bank', 'v2')).toEqual(REMOTE_VEC);
    expect(urls()).toEqual([LOCAL_URL, REMOTE_URL]);
    expect(winner()).toBe('remote');
    expect(fallback()).toBe('error');
    expect(callTo(REMOTE_URL)[1].headers.Authorization).toBe('Bearer k');
    expect(JSON.parse(callTo(REMOTE_URL)[1].body).model).toBe('model-x');
  });

  it('TEI 429: fallback is busy', async () => {
    local.mockImplementation(() => status(429));
    const service = await build(on);
    expect(await service.embedQuery('food bank', 'v2')).toEqual(REMOTE_VEC);
    expect(fallback()).toBe('busy');
  });

  it('TEI hangs: it times out and remote answers', async () => {
    fetchMock.mockImplementation((url: string, init: any) =>
      url === LOCAL_URL
        ? new Promise((_res, rej) =>
            init.signal.addEventListener('abort', () =>
              rej(new Error('aborted')),
            ),
          )
        : remote(),
    );
    const service = await build({ ...on, EMBEDDING_LOCAL_TIMEOUT_MS: '20' });
    expect(await service.embedQuery('food bank', 'v2')).toEqual(REMOTE_VEC);
    expect(fallback()).toBe('error');
  });

  describe('in-flight cap', () => {
    it('a call over the cap goes remote as busy; the counter frees on success', async () => {
      const releases = held();
      const service = await build({
        ...on,
        EMBEDDING_LOCAL_MAX_IN_FLIGHT: '1',
      });
      const first = service.embedQuery('food bank', 'v2');
      await tick();
      expect(await service.embedQuery('other', 'v2')).toEqual(REMOTE_VEC);
      expect(localCalls()).toBe(1);
      expect(fallback()).toBe('busy');
      releases[0](ok(LOCAL_VEC));
      expect(await first).toEqual(LOCAL_VEC);
      const third = service.embedQuery('third', 'v2');
      await tick();
      expect(localCalls()).toBe(2);
      releases[1](ok(LOCAL_VEC));
      expect(await third).toEqual(LOCAL_VEC);
    });

    it('the counter frees after a failure', async () => {
      const releases = held();
      const service = await build({
        ...on,
        EMBEDDING_LOCAL_MAX_IN_FLIGHT: '1',
      });
      const first = service.embedQuery('food bank', 'v2');
      await tick();
      releases[0](status(503));
      expect(await first).toEqual(REMOTE_VEC);
      const later = service.embedQuery('later', 'v2');
      await tick();
      expect(localCalls()).toBe(2);
      releases[1](ok(LOCAL_VEC));
      expect(await later).toEqual(LOCAL_VEC);
    });

    it.each([['0'], ['abc']])(
      'max in flight %p falls back to 8',
      async (value) => {
        const releases = held();
        const service = await build({
          ...on,
          EMBEDDING_LOCAL_MAX_IN_FLIGHT: value,
        });
        const calls = Array.from({ length: 8 }, (_v, i) =>
          service.embedQuery(`q${i}`, 'v2'),
        );
        await tick();
        expect(localCalls()).toBe(8);
        expect(await service.embedQuery('q9', 'v2')).toEqual(REMOTE_VEC);
        expect(localCalls()).toBe(8);
        expect(fallback()).toBe('busy');
        releases.forEach((release) => release(ok(LOCAL_VEC)));
        await Promise.all(calls);
      },
    );
  });

  it('both down: InternalServerErrorException and winner none', async () => {
    local.mockImplementation(() => status(503));
    remote.mockImplementation(() => status(500));
    const service = await build(on);
    await expect(service.embedQuery('food bank', 'v2')).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
    expect(winner()).toBe('none');
    expect(fallback()).toBe('error');
  });

  it.each([[undefined], ['v1' as const]])(
    'version %p stays on the remote URL with the flag on',
    async (version) => {
      const service = await build(on);
      expect(await service.embedQuery('food bank', version)).toEqual(
        REMOTE_VEC,
      );
      expect(urls()).toEqual([REMOTE_URL]);
      expect(winner()).toBeUndefined();
      expect(fallback()).toBeUndefined();
    },
  );

  it('v1 with remote down rejects and never calls TEI', async () => {
    remote.mockImplementation(() => status(500));
    const service = await build(on);
    await expect(service.embedQuery('food bank', 'v1')).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
    expect(local).not.toHaveBeenCalled();
  });

  it('flag on without a local URL: remote only', async () => {
    const service = await build({ EMBEDDING_LOCAL_FIRST_ENABLED: 'true' });
    expect(await service.embedQuery('food bank', 'v2')).toEqual(REMOTE_VEC);
    expect(urls()).toEqual([REMOTE_URL]);
    expect(winner()).toBeUndefined();
  });

  it.each([[undefined], ['false']])('flag %p keeps the race', async (value) => {
    const service = await build({
      EMBEDDING_LOCAL_BASE_URL: 'http://tei.local/v1',
      ...(value !== undefined && { EMBEDDING_LOCAL_FIRST_ENABLED: value }),
    });
    await service.embedQuery('food bank', 'v2');
    expect(urls().sort()).toEqual([LOCAL_URL, REMOTE_URL].sort());
    expect(fallback()).toBeUndefined();
    await flush();
  });

  it('TEI down and remote unusable: InternalServerErrorException', async () => {
    local.mockImplementation(() => status(503));
    remote.mockImplementation(() => ok([]));
    const service = await build(on);
    await expect(service.embedQuery('food bank', 'v2')).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
    expect(winner()).toBe('none');
  });

  it('cache: a fallback answer is stored under the race key only', async () => {
    local.mockImplementation(() => status(503));
    const service = await build({ ...on, EMBEDDING_CACHE_ENABLED: 'true' });
    expect(await service.embedQuery('food bank', 'v2')).toEqual(REMOTE_VEC);
    expect(sets).toEqual([
      queryEmbeddingCacheKey('race', 'model-x', 'food bank'),
    ]);
  });

  it('both down: nothing is cached', async () => {
    local.mockImplementation(() => status(503));
    remote.mockImplementation(() => status(500));
    const service = await build({ ...on, EMBEDDING_CACHE_ENABLED: 'true' });
    await expect(service.embedQuery('food bank', 'v2')).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
    expect(sets).toEqual([]);
  });

  it('cache: v2 stores under the race key and v1 under the remote key', async () => {
    const service = await build({ ...on, EMBEDDING_CACHE_ENABLED: 'true' });
    expect(await service.embedQuery('food bank', 'v2')).toEqual(LOCAL_VEC);
    expect(await service.embedQuery('food bank', 'v1')).toEqual(REMOTE_VEC);
    expect(sets).toEqual([
      queryEmbeddingCacheKey('race', 'model-x', 'food bank'),
      queryEmbeddingCacheKey('remote', 'model-x', 'food bank'),
    ]);
    expect(urls()).toEqual([LOCAL_URL, REMOTE_URL]);
  });
});
