import { V2AnswerNoticeDto } from './answer.dto';

export const PARTIAL_RESULTS_TEXT =
  'Some results could not be read in time. The list or its counts may be incomplete. Try again.';

/** Notices that come from the state of this answer. Always sent, never behind `debug`. */
export function noticesOf(answer: { partial?: true }): V2AnswerNoticeDto[] {
  return answer.partial
    ? [{ code: 'partial_results', text: PARTIAL_RESULTS_TEXT }]
    : [];
}
