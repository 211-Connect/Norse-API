import {
  isMarkedNotStorable,
  markNotStorable,
} from '../../../common/interceptors/cdn-cache-control.interceptor';
import { V2SearchResponseDto } from '../dto/v2-search-response.dto';
import { V2SearchAnswerDto } from './answer.dto';
import { toDebug } from './debug';
import { PlaceRequest, toLocation } from './location';
import { OldRequestName } from '../old-request-names';
import { needNamesOf } from './need-names';
import { NoticeSource, noticesOf } from './notices';
import { toAnswerQuestion } from './questions';
import { toResult } from './results';

export type InternalAnswer = V2SearchResponseDto & {
  partial?: true;
  relevance_cutoff?: unknown;
  optional_questions_off?: true;
  named_organization?: NoticeSource['named_organization'];
};

const totalOf = (answer: V2SearchResponseDto): number => {
  const total = answer.search.hits.total;
  return typeof total === 'number' ? total : (total?.value ?? 0);
};

/**
 * The one place that turns the internal answer into the switch-day answer.
 * Runs after the answer cache read, so the cache keeps one full answer and a
 * request never sees another request's `debug` or notices.
 */
export function toSwitchDayAnswer(
  answer: InternalAnswer,
  options: {
    debug: boolean;
    place?: PlaceRequest;
    locale?: string;
    oldNames?: OldRequestName[];
  },
): V2SearchAnswerDto {
  const {
    search: _search,
    partial: _partial,
    optional_questions_off: _questionsOff,
    relevance_cutoff,
    list,
    clarification,
    crisis_more,
    weak_match: _weak,
    nearby: _nearby,
    need_tabs_failed: _tabsFailed,
    location_used: _locationUsed,
    named_organization: _namedOrganization,
    location_note: _locationNote,
    resolved_location: _resolved,
    ...rest
  } = answer;
  void [
    _search,
    _partial,
    _questionsOff,
    _weak,
    _nearby,
    _tabsFailed,
    _locationUsed,
    _namedOrganization,
    _locationNote,
    _resolved,
  ];
  const { questions, phone_line } = clarification;
  const notices = noticesOf(answer, options.oldNames);
  const body: V2SearchAnswerDto = {
    ...rest,
    ...(list && {
      relevance_cutoff: list === 'all' ? ('loose' as const) : ('on' as const),
    }),
    total_items: totalOf(answer),
    results: answer.search.hits.hits.map(toResult),
    ...(crisis_more && { crisis_more: crisis_more.map(toResult) }),
    location: toLocation(answer, options.place ?? {}),
    questions: questions.map((q) => toAnswerQuestion(q, options.locale)),
    ...(phone_line && { phone_line }),
    ...(notices.length > 0 && { notices }),
  };
  const need_names = needNamesOf(body, options.locale);
  const out: V2SearchAnswerDto = {
    ...body,
    ...(Object.keys(need_names).length > 0 && { need_names }),
    ...(options.debug && { debug: toDebug(answer, relevance_cutoff) }),
  };
  return isMarkedNotStorable(answer) || options.place?.lookupFailed
    ? markNotStorable(out)
    : out;
}
