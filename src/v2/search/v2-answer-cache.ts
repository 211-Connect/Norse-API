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

const stemEchoesText = (answer: V2SearchResponseDto): boolean =>
  answer.clarification.questions.some((q) => q.id === 'spread');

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
    if (stemEchoesText(answer)) return Promise.resolve();
    return this.requestCache.setMany(
      { [key]: withEchoedText(answer, null) },
      this.ttlMs(),
    );
  }

  private ttlMs(): number {
    const ms = Number(this.config.get<string>('V2_ANSWER_CACHE_TTL_MS'));
    return Number.isInteger(ms) && ms > 0 ? ms : DEFAULT_V2_ANSWER_CACHE_TTL_MS;
  }
}
