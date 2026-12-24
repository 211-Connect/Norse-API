import { Injectable } from '@nestjs/common';
import { RequestCacheService } from '../../common/services/cache/request-cache.service';
import { MetricsService } from '../../metrics/metrics.service';
import { V2SearchResponseDto } from './dto/v2-search-response.dto';

export const DEFAULT_V2_ANSWER_CACHE_TTL_MS = 5 * 60 * 1000;

const isAnswer = (value: unknown): value is V2SearchResponseDto => {
  const answer = value as Partial<V2SearchResponseDto> | null | undefined;
  return (
    !!answer?.search?.hits &&
    !!answer.intent &&
    Array.isArray(answer.clarification?.questions)
  );
};

export interface ListedService {
  leader: string;
  followers: string[];
}

export interface DecidedList {
  services: readonly ListedService[];
  complete: boolean;
  asksEmergency: boolean;
}

type StoredService = [leader: string, ...followers: string[]];

const isStoredOrder = (value: unknown): value is StoredService[] =>
  Array.isArray(value) &&
  value.every(
    (ids) =>
      Array.isArray(ids) &&
      ids.length > 0 &&
      ids.every((id) => typeof id === 'string'),
  );

const stemEchoesText = (answer: V2SearchResponseDto): boolean =>
  answer.clarification.questions.some((q) => q.kind === 'spread');

const withEchoedText = (
  answer: V2SearchResponseDto,
  query: string | null,
): V2SearchResponseDto => ({
  ...answer,
  intent: { ...answer.intent, query },
});

@Injectable()
export class V2AnswerCache {
  constructor(
    private readonly requestCache: RequestCacheService,
    private readonly metrics: MetricsService,
  ) {}

  async read(
    key: string,
    text: string,
  ): Promise<V2SearchResponseDto | undefined> {
    const [stored] = await this.requestCache.getMany<unknown>([key]);
    const answer = isAnswer(stored)
      ? withEchoedText(stored, text.trim().length > 0 ? text : null)
      : undefined;
    this.metrics.recordCacheAccess('v2-answer', answer ? 'hit' : 'miss');
    return answer;
  }

  write(key: string, answer: V2SearchResponseDto): Promise<void> {
    if (stemEchoesText(answer)) return Promise.resolve();
    return this.requestCache.setMany(
      { [key]: withEchoedText(answer, null) },
      DEFAULT_V2_ANSWER_CACHE_TTL_MS,
    );
  }

  async readListOrder(key: string): Promise<ListedService[] | undefined> {
    const [stored] = await this.requestCache.getMany<unknown>([key]);
    const order = isStoredOrder(stored)
      ? stored.map(([leader, ...followers]) => ({ leader, followers }))
      : undefined;
    this.metrics.recordCacheAccess('v2-list-order', order ? 'hit' : 'miss');
    return order;
  }

  writeListOrder(
    key: string,
    { services, complete, asksEmergency }: DecidedList,
  ): Promise<void> {
    if (!complete || asksEmergency) return Promise.resolve();
    const order = services.map(({ leader, followers }): StoredService => [
      leader,
      ...followers,
    ]);
    return this.requestCache.setMany(
      { [key]: order },
      DEFAULT_V2_ANSWER_CACHE_TTL_MS,
    );
  }
}
