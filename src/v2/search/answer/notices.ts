import { oldNameNotices, OldRequestName } from '../old-request-names';
import { V2AnswerNoticeDto } from './answer.dto';

export const PARTIAL_RESULTS_TEXT =
  'Some results could not be read in time. The list or its counts may be incomplete. Try again.';

/** Notices for this answer and this request. Always sent, never behind `debug`, never stored in the cache. */
export function noticesOf(
  answer: { partial?: true },
  oldNames: OldRequestName[] = [],
): V2AnswerNoticeDto[] {
  return [
    ...(answer.partial
      ? [{ code: 'partial_results', text: PARTIAL_RESULTS_TEXT }]
      : []),
    ...oldNameNotices(oldNames),
  ];
}
