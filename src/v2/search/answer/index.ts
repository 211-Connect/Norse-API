import {
  isMarkedNotStorable,
  markNotStorable,
} from '../../../common/interceptors/cdn-cache-control.interceptor';
import { V2SearchResponseDto } from '../dto/v2-search-response.dto';
import { V2SearchAnswerDto } from './answer.dto';
import { toDebug } from './debug';
import { noticesOf } from './notices';
import { toResult } from './results';

export type InternalAnswer = V2SearchResponseDto & {
  partial?: true;
  relevance_cutoff?: unknown;
};

const totalOf = (answer: V2SearchResponseDto): number => {
  const total = answer.search.hits.total;
  return typeof total === 'number' ? total : (total?.value ?? 0);
};

const withoutLookupFlag = ({
  town_lookup_failed: _failed,
  ...kept
}: NonNullable<V2SearchResponseDto['location_used']>) => {
  void _failed;
  return kept;
};

/**
 * The one place that turns the internal answer into the switch-day answer.
 * Runs after the answer cache read, so the cache keeps one full answer and a
 * request never sees another request's `debug` or notices.
 */
export function toSwitchDayAnswer(
  answer: InternalAnswer,
  options: { debug: boolean },
): V2SearchAnswerDto {
  const {
    search: _search,
    partial: _partial,
    relevance_cutoff,
    clarification,
    crisis_more,
    weak_match: _weak,
    nearby: _nearby,
    need_tabs_failed: _tabsFailed,
    location_used,
    ...rest
  } = answer;
  void [_search, _partial, _weak, _nearby, _tabsFailed];
  const { rules_version: _clarificationRules, ...questions } = clarification;
  void _clarificationRules;
  const notices = noticesOf(answer);
  const out: V2SearchAnswerDto = {
    ...rest,
    ...(location_used && { location_used: withoutLookupFlag(location_used) }),
    total_items: totalOf(answer),
    results: answer.search.hits.hits.map(toResult),
    ...(crisis_more && { crisis_more: crisis_more.map(toResult) }),
    clarification: questions,
    ...(notices.length > 0 && { notices }),
    ...(options.debug && { debug: toDebug(answer, relevance_cutoff) }),
  };
  return isMarkedNotStorable(answer) ? markNotStorable(out) : out;
}
