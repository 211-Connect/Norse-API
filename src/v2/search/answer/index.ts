import {
  isMarkedNotStorable,
  markNotStorable,
} from '../../../common/interceptors/cdn-cache-control.interceptor';
import { V2SearchResponseDto } from '../dto/v2-search-response.dto';
import { V2SearchAnswerDto } from './answer.dto';
import { toDebug } from './debug';
import type { RankTrace } from '../../../search/internal/ranking/rank-trace';
import { PlaceRequest, toLocation } from './location';
import { OldRequestName } from '../old-request-names';
import { needNamesOf } from './need-names';
import { NoticeSource, noticesOf } from './notices';
import { toAnswerQuestion } from './questions';
import { toCrisisMoreResult, toResult } from './results';

export type InternalAnswer = V2SearchResponseDto & {
  partial?: true;
  relevance_cutoff?: unknown;
  optional_questions_off?: true;
  named_organization?: NoticeSource['named_organization'];
};

type BuiltHere =
  | 'relevance_cutoff'
  | 'location'
  | 'total_items'
  | 'results'
  | 'crisis_more'
  | 'questions'
  | 'phone_line'
  | 'notices'
  | 'need_names'
  | 'debug';

const COPIED = {
  facets: true,
  grouped_by: true,
  corrected_query: true,
  pins: true,
  need_tabs: true,
  intent: true,
  model_version: true,
  rules_version: true,
} satisfies Record<Exclude<keyof V2SearchAnswerDto, BuiltHere>, true>;

type CopiedField = keyof typeof COPIED;

const copiedFieldsOf = (answer: InternalAnswer) =>
  Object.fromEntries(
    Object.keys(COPIED)
      .filter((field) => field in answer)
      .map((field) => [field, answer[field as CopiedField]]),
  ) as Pick<V2SearchAnswerDto, CopiedField>;

const totalOf = (answer: V2SearchResponseDto): number => {
  const total = answer.search.hits.total;
  return typeof total === 'number' ? total : (total?.value ?? 0);
};

/**
 * The one place that turns the internal answer into the switch-day answer.
 * An internal field stays internal until it is published here.
 * Runs after the answer cache read, so the cache keeps one full answer and a
 * request never sees another request's `debug` or notices.
 */
export function toSwitchDayAnswer(
  answer: InternalAnswer,
  options: {
    debug: boolean;
    rankTrace?: RankTrace;
    place?: PlaceRequest;
    locale?: string;
    oldNames?: OldRequestName[];
  },
): V2SearchAnswerDto {
  const { list, clarification, crisis_more, relevance_cutoff } = answer;
  const { questions, phone_line } = clarification;
  const notices = noticesOf(answer, options.oldNames);
  const body: V2SearchAnswerDto = {
    ...copiedFieldsOf(answer),
    ...(list && {
      relevance_cutoff: list === 'all' ? ('loose' as const) : ('on' as const),
    }),
    total_items: totalOf(answer),
    results: answer.search.hits.hits.map(toResult),
    ...(crisis_more && { crisis_more: crisis_more.map(toCrisisMoreResult) }),
    location: toLocation(answer, options.place ?? {}),
    questions: questions.map((q) => toAnswerQuestion(q, options.locale)),
    ...(phone_line && { phone_line }),
    ...(notices.length > 0 && { notices }),
  };
  const need_names = needNamesOf(body, options.locale);
  const out: V2SearchAnswerDto = {
    ...body,
    ...(Object.keys(need_names).length > 0 && { need_names }),
    ...(options.debug && {
      debug: toDebug(answer, relevance_cutoff, options.rankTrace),
    }),
  };
  return isMarkedNotStorable(answer) || options.place?.lookupFailed
    ? markNotStorable(out)
    : out;
}
