import { Injectable } from '@nestjs/common';
import { RequestCacheService } from '../../common/services/cache/request-cache.service';
import { MetricsService } from '../../metrics/metrics.service';
import type {
  DecidedList,
  ListFacts,
} from '../../search/internal/ranking/decided-list';
import { RESULT_LISTS } from '../../search/internal/relevance-cutoff/fused-cut';
import { queryWords } from '../../search/internal/text-matching/query-words';
import {
  ChangedWord,
  changedWords,
  withChangedWords,
} from '../../search/internal/text-matching/word-rarity';
import type { InternalAnswer } from './answer';
import { V2SearchResponseDto } from './dto/v2-search-response.dto';
import type { AppliedTown } from './typed-town/detect';

export const DEFAULT_V2_ANSWER_CACHE_TTL_MS = 5 * 60 * 1000;

const isAnswer = (value: unknown): value is V2SearchResponseDto => {
  const answer = value as Partial<V2SearchResponseDto> | null | undefined;
  return (
    !!answer?.search?.hits &&
    !!answer.intent &&
    Array.isArray(answer.clarification?.questions)
  );
};

export interface SavedList {
  list: DecidedList;
  /** The `weak` of the answer: a later page does not judge the text again. */
  weak: boolean;
  /** The typed town the list was decided in: a later page keeps it when its own lookup fails. */
  town?: AppliedTown;
}

type StoredGroup = [groupId: string, ...ids: string[]];

interface StoredList {
  services: StoredGroup[];
  copies?: StoredGroup[];
  locations?: string[];
  facts: ListFacts;
  weak: boolean;
  town?: AppliedTown;
}

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

const areGroups = (value: unknown): value is StoredGroup[] =>
  Array.isArray(value) &&
  value.every((ids) => isStrings(ids) && ids.length > 1);

const isFacts = (value: unknown): value is ListFacts => {
  if (!value || typeof value !== 'object') return false;
  const { list, nearby, cutoff, nameClaim } = value as ListFacts;
  return (
    (list === undefined || RESULT_LISTS.includes(list)) &&
    (nearby === undefined || nearby === 'some' || nearby === 'none') &&
    (cutoff === undefined || typeof cutoff?.applied === 'boolean') &&
    (nameClaim === undefined || isStrings(nameClaim?.org_ids))
  );
};

const isTown = (value: unknown): value is AppliedTown => {
  const town = value as Partial<AppliedTown> | null | undefined;
  return (
    town?.kind === 'apply' &&
    typeof town.matched_text === 'string' &&
    typeof town.region?.id === 'string'
  );
};

const isStoredList = (value: unknown): value is StoredList => {
  const stored = value as Partial<StoredList> | null | undefined;
  return (
    areGroups(stored?.services) &&
    (stored.copies === undefined || areGroups(stored.copies)) &&
    (stored.locations === undefined || isStrings(stored.locations)) &&
    isFacts(stored.facts) &&
    typeof stored.weak === 'boolean' &&
    (stored.town === undefined || isTown(stored.town))
  );
};

const toStored = ({ list, weak, town }: SavedList): StoredList => {
  const { services, copies, locations, facts } = list;
  return {
    services: services.map(({ groupId, leader, followers }): StoredGroup => [
      groupId,
      leader,
      ...followers,
    ]),
    ...(copies && {
      copies: copies.map(({ groupId, ids }): StoredGroup => [groupId, ...ids]),
    }),
    ...(locations && { locations: [...locations] }),
    facts,
    weak,
    ...(town && { town }),
  };
};

const fromStored = ({
  services,
  copies,
  locations,
  facts,
  weak,
  town,
}: StoredList): SavedList => ({
  list: {
    services: services.map(([groupId, leader, ...followers]) => ({
      groupId,
      leader,
      followers,
    })),
    ...(copies && {
      copies: copies.map(([groupId, ...ids]) => ({ groupId, ids })),
    }),
    ...(locations && { locations }),
    facts,
  },
  weak,
  ...(town && { town }),
});

type StoredAnswer = V2SearchResponseDto & { corrections?: ChangedWord[] };

const holdsWholeText = (held: string, text: string): boolean => {
  const words = queryWords(text);
  const heldWords = new Set(queryWords(held));
  return words.length > 1 && words.every((word) => heldWords.has(word));
};

/**
 * The one rule for what Redis may hold of a person's text: never all of it.
 * `undefined` when the answer cannot be stored within that rule. A new field
 * that repeats the text belongs here.
 */
const toStoredAnswer = (answer: InternalAnswer): StoredAnswer | undefined => {
  if (answer.clarification.questions.some((q) => q.kind === 'spread')) {
    return undefined;
  }
  const { corrected_query: corrected, ...rest } = answer;
  const text = answer.intent.query ?? '';
  const corrections =
    corrected === undefined ? [] : changedWords(text, corrected);
  if (!corrections) return undefined;
  const echoes = [
    corrections.map(([, word]) => word).join(' '),
    answer.named_organization?.words,
    answer.named_organization?.organization_name,
    answer.location_used?.matched_text,
    ...(answer.location_note?.options.map((o) => o.matched_text) ?? []),
  ];
  const whole = echoes.some(
    (echo) =>
      !!echo &&
      [text, corrected ?? ''].some((full) => holdsWholeText(echo, full)),
  );
  if (whole) return undefined;
  return {
    ...rest,
    ...(corrections.length > 0 && { corrections }),
    intent: { ...rest.intent, query: null },
  };
};

const fromStoredAnswer = (
  { corrections, ...answer }: StoredAnswer,
  text: string,
): V2SearchResponseDto => ({
  ...answer,
  ...(corrections && {
    corrected_query: withChangedWords(text, corrections),
  }),
  intent: { ...answer.intent, query: text.trim().length > 0 ? text : null },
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
      ? fromStoredAnswer(stored, text)
      : undefined;
    this.metrics.recordCacheAccess('v2-answer', answer ? 'hit' : 'miss');
    return answer;
  }

  write(key: string, answer: V2SearchResponseDto): Promise<void> {
    const stored = toStoredAnswer(answer);
    if (!stored) return Promise.resolve();
    return this.requestCache.setMany(
      { [key]: stored },
      DEFAULT_V2_ANSWER_CACHE_TTL_MS,
    );
  }

  async readListOrder(key: string): Promise<SavedList | undefined> {
    const [stored] = await this.requestCache.getMany<unknown>([key]);
    const saved = isStoredList(stored) ? fromStored(stored) : undefined;
    this.metrics.recordCacheAccess('v2-list-order', saved ? 'hit' : 'miss');
    return saved;
  }

  writeListOrder(
    key: string,
    {
      complete,
      asksEmergency,
      ...saved
    }: SavedList & { complete: boolean; asksEmergency: boolean },
  ): Promise<void> {
    if (!complete || asksEmergency) return Promise.resolve();
    return this.requestCache.setMany(
      { [key]: toStored(saved) },
      DEFAULT_V2_ANSWER_CACHE_TTL_MS,
    );
  }
}
