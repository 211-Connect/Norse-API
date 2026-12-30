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

function build(stored: unknown) {
  const getMany = jest.fn().mockResolvedValue([stored]);
  const setMany = jest.fn().mockResolvedValue(undefined);
  const recordCacheAccess = jest.fn();
  const cache = new V2AnswerCache(
    { getMany, setMany } as unknown as RequestCacheService,
    { recordCacheAccess } as unknown as MetricsService,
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
        questions: [{ kind: 'spread', stem: 'Which kind of private words?' }],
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

  const echoing = (over: object) =>
    ({
      ...answer,
      intent: { query: 'Salvation Army', needs: [] },
      ...over,
    }) as unknown as V2SearchResponseDto;

  it.each([
    ['organization words', { named_organization: { words: 'Salvation Army' } }],
    [
      'organization name',
      { named_organization: { organization_name: 'salvation army' } },
    ],
    ['place words', { location_used: { matched_text: 'salvation army' } }],
    [
      'offered place words',
      { location_note: { options: [{ matched_text: 'salvation army' }] } },
    ],
    [
      'corrected words, one by one',
      {
        intent: { query: 'Salvaton Amry', needs: [] },
        corrected_query: 'Salvation Army',
      },
    ],
    [
      'organization, place and corrected words together',
      {
        intent: { query: 'Salvaton Army Yakima', needs: [] },
        corrected_query: 'Salvation Army Yakima',
        named_organization: { words: 'Salvation Army' },
        location_used: { matched_text: 'yakima' },
      },
    ],
  ])('stores no answer whose %s make up the whole text', async (_n, over) => {
    const { cache, setMany } = build(undefined);
    await cache.write('k', echoing(over));
    expect(setMany).not.toHaveBeenCalled();
  });

  it('stores an answer that echoes only a part of the text', async () => {
    const { cache, setMany } = build(undefined);
    await cache.write(
      'k',
      echoing({
        intent: { query: 'food in Yakima', needs: [] },
        location_used: { matched_text: 'yakima' },
      }),
    );
    expect(setMany).toHaveBeenCalled();
  });
});
