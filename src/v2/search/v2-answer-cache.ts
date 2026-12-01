import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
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

/** `intent.query` echoes the typed text, which is not kept in Redis. */
const withEchoedText = (
  answer: V2SearchResponseDto,
  query: string | null,
): V2SearchResponseDto => ({
  ...answer,
  intent: { ...answer.intent, query },
});

/**
 * Finished `/v2/search` answers in the request Redis. The caller decides what
 * may be stored: never a degraded answer, never one with the emergency
 * question. A Redis failure is a miss (RequestCacheService never rejects here).
 */
@Injectable()
export class V2AnswerCache {
  constructor(
    private readonly requestCache: RequestCacheService,
    private readonly metrics: MetricsService,
    private readonly config: ConfigService,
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
    return this.requestCache.setMany(
      { [key]: withEchoedText(answer, null) },
      this.ttlMs(),
    );
  }

  /** `V2_ANSWER_CACHE_TTL_MS`. 0 would mean "never expires", so it is not accepted. */
  private ttlMs(): number {
    const ms = Number(this.config.get<string>('V2_ANSWER_CACHE_TTL_MS'));
    return Number.isInteger(ms) && ms > 0 ? ms : DEFAULT_V2_ANSWER_CACHE_TTL_MS;
  }
}
