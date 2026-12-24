import { Cache } from 'cache-manager';
import { ConfigService } from '@nestjs/config';
import { RequestCacheService } from '../../common/services/cache/request-cache.service';
import { REQUEST_CACHE_LIMIT_MS } from '../../common/services/cache/request-cache-limit';
import { MetricsService } from '../../metrics/metrics.service';
import { ListedService, V2AnswerCache } from './v2-answer-cache';

const FIVE_MINUTES_MS = 300_000;
const never = () => new Promise<never>(() => undefined);

const services: ListedService[] = [
  { leader: 'a', followers: ['a2', 'a3'] },
  { leader: 'b', followers: [] },
];

function build(redis: { mget?: jest.Mock; mset?: jest.Mock } = {}) {
  const stored = new Map<string, string>();
  const mget =
    redis.mget ??
    jest.fn(async (keys: string[]) =>
      keys.map((key) =>
        stored.has(key) ? JSON.parse(stored.get(key)!) : undefined,
      ),
    );
  const mset =
    redis.mset ??
    jest.fn(async (entries: { key: string; value: unknown }[]) => {
      for (const { key, value } of entries) {
        stored.set(key, JSON.stringify(value));
      }
    });
  const recordCacheAccess = jest.fn();
  const metrics = { recordCacheAccess } as unknown as MetricsService;
  const requestCache = new RequestCacheService(
    { mget, mset } as unknown as Cache,
    metrics,
    { get: () => undefined } as unknown as ConfigService,
  );
  return {
    cache: new V2AnswerCache(requestCache, metrics),
    stored,
    mset,
    recordCacheAccess,
  };
}

const complete = { services, complete: true, asksEmergency: false };

describe('V2AnswerCache list order', () => {
  it('gives back the saved order, leaders with their followers', async () => {
    const { cache, recordCacheAccess } = build();
    await cache.writeListOrder('k', complete);
    await expect(cache.readListOrder('k')).resolves.toEqual(services);
    expect(recordCacheAccess).toHaveBeenCalledWith('v2-list-order', 'hit');
  });

  it('gives back an empty list as a list, not as nothing saved', async () => {
    const { cache } = build();
    await cache.writeListOrder('k', { ...complete, services: [] });
    await expect(cache.readListOrder('k')).resolves.toEqual([]);
  });

  it('saves for 5 minutes, ids only', async () => {
    const { cache, mset } = build();
    const withCard = services.map((s) => ({ ...s, name: 'Food Bank' }));
    await cache.writeListOrder('k', { ...complete, services: withCard });
    expect(mset).toHaveBeenCalledWith([
      { key: 'k', value: [['a', 'a2', 'a3'], ['b']], ttl: FIVE_MINUTES_MS },
    ]);
  });

  it.each([
    ['an incomplete list', { complete: false }],
    ['the list of an emergency answer', { asksEmergency: true }],
  ])('never saves %s', async (_name, over) => {
    const { cache, mset } = build();
    await cache.writeListOrder('k', { ...complete, ...over });
    expect(mset).not.toHaveBeenCalled();
  });

  it.each([
    ['nothing', undefined],
    ['a finished answer', { search: { hits: { hits: [] } } }],
    ['a string', 'x'],
    ['a service with no leader', [['a'], []]],
    ['an id that is no string', [['a', 7]]],
  ])('reads %s as nothing saved', async (_name, value) => {
    const { cache, recordCacheAccess } = build({
      mget: jest.fn().mockResolvedValue([value]),
    });
    await expect(cache.readListOrder('k')).resolves.toBeUndefined();
    expect(recordCacheAccess).toHaveBeenCalledWith('v2-list-order', 'miss');
  });

  it('a Redis fault is nothing saved, never an error', async () => {
    const down = jest.fn().mockRejectedValue(new Error('redis down'));
    const { cache } = build({ mget: down, mset: down });
    await expect(cache.writeListOrder('k', complete)).resolves.toBeUndefined();
    await expect(cache.readListOrder('k')).resolves.toBeUndefined();
  });

  it('a slow Redis is nothing saved after the cache limit', async () => {
    jest.useFakeTimers();
    try {
      const { cache } = build({ mget: jest.fn(never), mset: jest.fn(never) });
      const both = Promise.all([
        cache.writeListOrder('k', complete),
        cache.readListOrder('k'),
      ]);
      await jest.advanceTimersByTimeAsync(REQUEST_CACHE_LIMIT_MS);
      await expect(both).resolves.toEqual([undefined, undefined]);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    [0, 90_000],
    [3, 330_000],
    [10, 880_000],
  ])(
    'an entry of 2,000 services with %i followers each stays under %i bytes',
    async (followers, limit) => {
      const { cache, stored } = build();
      const id = (n: number) =>
        `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
      const long = Array.from({ length: 2000 }, (_, i) => ({
        leader: id(i * 11),
        followers: Array.from({ length: followers }, (_f, j) =>
          id(i * 11 + j + 1),
        ),
      }));
      await cache.writeListOrder('k', { ...complete, services: long });
      expect(stored.get('k')!.length).toBeLessThan(limit);
      await expect(cache.readListOrder('k')).resolves.toEqual(long);
    },
  );
});
