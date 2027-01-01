import { emergencyBand } from './bands';
import { CUTOFFS } from './config';
import { scoreOf } from './scores';
import { NX } from './sune';
import { AiClassificationSetting, RulesRequest, RulesSignals } from './types';

/** Raw top score of the keyword list and of the vector list; 0 when a list has no hit. */
export type JudgeTops = { keyword_top: number; vector_top: number };

/**
 * Weak match (ISS-2796, signal D; Lucas 2026-11-18): the text found nothing
 * the three judges trust. All rules must hold:
 * 1. There is text and AI classification is on.
 * 2. The need model answered (an error or timeout is never weak).
 * 3. The emergency check is calm: no popup band, no failed check, no keyword
 *    floor hit, no caller U-0. The soft band can be weak (its card still shows).
 * 4. Keyword judge K < keywordBelow. K is 0 when the text has no content word.
 * 5. Need judge N < needBelow: best need score, N-X left out, missing = 0.
 * 6. Vector judge V < vectorBelow.
 * 7. The judges are known. Without them (the search did not take the fused
 *    path) the query is never weak.
 *
 * Rules 1, 2, 3 and 5 need no search: `weakLimitsOf` reads them and says under
 * which judge tops the text is weak. Rules 4, 6 and 7 are `isUnder`. When only
 * rule 4 fails, the words were found and lead: `areOnlyWordsSure`.
 */
export function weakLimitsOf(input: {
  req: RulesRequest;
  signals: RulesSignals;
  ai: AiClassificationSetting;
  has_content_word_raw: boolean;
}): JudgeTops | undefined {
  const { req, signals, ai, has_content_word_raw } = input;
  const cut = CUTOFFS.weakMatch;
  if (!req.has_text || ai !== 'on') return undefined;
  if (signals.needs.status !== 'ok') return undefined;
  // Signal D as measured: the popup band, a floor hit or a failed check
  // protects the text. The soft band does not: its card shows next to
  // crisis services only (Lucas 2026-11-17: "help" is nonsense).
  const band = emergencyBand(signals.emergency);
  if (
    band === 'popup' ||
    band === 'unknown' ||
    signals.emergency?.floor_hit === true ||
    req.urgency === 'U-0'
  ) {
    return undefined;
  }

  const scores = signals.needs.scores ?? {};
  let need = 0;
  for (const code of Object.keys(scores)) {
    if (code !== NX) need = Math.max(need, scoreOf(scores, code));
  }
  if (!(need < cut.needBelow)) return undefined;

  return {
    keyword_top: has_content_word_raw ? cut.keywordBelow : Infinity,
    vector_top: cut.vectorBelow,
  };
}

type Judged = [
  judges: JudgeTops | null | undefined,
  limits: JudgeTops | undefined,
];

const isMeaningUnsure = (...[judges, limits]: Judged): boolean =>
  judges != null &&
  limits !== undefined &&
  judges.vector_top < limits.vector_top;

const areWordsFound = (...[judges, limits]: Judged): boolean =>
  judges != null &&
  limits !== undefined &&
  judges.keyword_top >= limits.keyword_top;

export const isUnder = (...judged: Judged): boolean =>
  isMeaningUnsure(...judged) && !areWordsFound(...judged);

/**
 * Services hold the typed words, but neither the need model nor the closeness
 * in meaning can be trusted.
 */
export const areOnlyWordsSure = (...judged: Judged): boolean =>
  isMeaningUnsure(...judged) && areWordsFound(...judged);

type MatchInput = Parameters<typeof weakLimitsOf>[0] & {
  judges: JudgeTops | null;
};

export const isWeakMatch = ({ judges, ...text }: MatchInput): boolean =>
  isUnder(judges, weakLimitsOf(text));

export const wordsBeatMeaning = ({ judges, ...text }: MatchInput): boolean =>
  areOnlyWordsSure(judges, weakLimitsOf(text));
