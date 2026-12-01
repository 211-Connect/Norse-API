import { ConfigService } from '@nestjs/config';
import { RequestCacheService } from '../../common/services/cache/request-cache.service';
import { MetricsService } from '../../metrics/metrics.service';
import {
  DEFAULT_V2_ANSWER_CACHE_TTL_MS,
  V2AnswerCache,
} from './v2-answer-cache';
import { V2SearchResponseDto } from './dto/v2-search-response.dto';

const answer = {
  search: { hits: { hits: [] } },
  intent: { query: null, needs: [] },
  clarification: { questions: [] },
} as unknown as V2SearchResponseDto;

function build(stored: unknown, ttl?: string) {
  const getMany = jest.fn().mockResolvedValue([stored]);
  const setMany = jest.fn().mockResolvedValue(undefined);
  const recordCacheAccess = jest.fn();
  const cache = new V2AnswerCache(
    { getMany, setMany } as unknown as RequestCacheService,
    { recordCacheAccess } as unknown as MetricsService,
    {
      get: (k: string) => (k === 'V2_ANSWER_CACHE_TTL_MS' ? ttl : undefined),
    } as unknown as ConfigService,
  );
  return { cache, getMany, setMany, recordCacheAccess };
}

describe('V2AnswerCache', () => {
  it('counts a hit and returns the stored answer', async () => {
    const { cache, recordCacheAccess } = build(answer);
    await expect(cache.read('k', '')).resolves.toEqual(answer);
    expect(recordCacheAccess).toHaveBeenCalledWith('v2-answer', 'hit');
  });

  it.each([
    ['nothing', undefined],
    ['a value of the wrong shape', { search: {} }],
    ['a string', 'x'],
  ])('counts a miss for %s', async (_name, stored) => {
    const { cache, recordCacheAccess } = build(stored);
    await expect(cache.read('k', '')).resolves.toBeUndefined();
    expect(recordCacheAccess).toHaveBeenCalledWith('v2-answer', 'miss');
  });

  it('keeps the search text out of Redis and puts it back on a hit', async () => {
    const typed = {
      ...answer,
      intent: { query: 'my private text', needs: [] },
    } as unknown as V2SearchResponseDto;
    const { cache, setMany } = build(undefined);
    await cache.write('k', typed);
    const stored = setMany.mock.calls[0][0].k;
    expect(JSON.stringify(stored)).not.toContain('my private text');
    expect(typed.intent.query).toBe('my private text');

    const hit = build(stored);
    await expect(hit.cache.read('k', 'my private text')).resolves.toEqual(
      typed,
    );
    await expect(hit.cache.read('k', '  ')).resolves.toMatchObject({
      intent: { query: null },
    });
  });

  it('stores no answer whose question repeats the typed words', async () => {
    const { cache, setMany } = build(undefined);
    await cache.write('k', {
      ...answer,
      clarification: {
        questions: [{ id: 'spread', stem: 'Which kind of private words?' }],
      },
    } as unknown as V2SearchResponseDto);
    expect(setMany).not.toHaveBeenCalled();
  });

  it('stores for 5 minutes by default', async () => {
    const { cache, setMany } = build(undefined);
    await cache.write('k', answer);
    expect(DEFAULT_V2_ANSWER_CACHE_TTL_MS).toBe(300_000);
    expect(setMany).toHaveBeenCalledWith({ k: answer }, 300_000);
  });

  it('takes the lifetime from V2_ANSWER_CACHE_TTL_MS', async () => {
    const { cache, setMany } = build(undefined, '60000');
    await cache.write('k', answer);
    expect(setMany).toHaveBeenCalledWith({ k: answer }, 60_000);
  });

  it.each(['0', '-1', 'abc', '', '1.5'])(
    'uses the default for the bad lifetime %p (never "forever")',
    async (ttl) => {
      const { cache, setMany } = build(undefined, ttl);
      await cache.write('k', answer);
      expect(setMany).toHaveBeenCalledWith({ k: answer }, 300_000);
    },
  );
});
