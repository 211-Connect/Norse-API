import type {
  Clarification,
  Hotline,
  Question,
  QuestionKind,
  QuestionOption,
  QuestionType,
} from './types';

/**
 * Question contract v2: the response shape of a question. The engine keeps
 * `importance`, `priority`, `value`, `uncertainty`, `reason`, `step` and the
 * option `score` inside; the response carries `placement` instead.
 *
 * This file only maps. Which questions are asked is the engine's job
 * (`buildCandidates`, `finalize`). Every object is built from an allow list, so
 * a new engine field never reaches the response by itself.
 */
export const CONTRACT_TYPES = ['emergency', 'urgency', 'need'] as const;
export const PLACEMENTS = ['popup', 'before_results', 'with_results'] as const;
export const QUESTION_KINDS = [
  'emergency',
  'urgency_ask',
  'urgency_confirm',
  'start',
  'spread',
  'no_match',
  'area',
  'broaden',
] as const satisfies readonly QuestionKind[];
export type ContractType = (typeof CONTRACT_TYPES)[number];
export type Placement = (typeof PLACEMENTS)[number];

export type ContractOption = Omit<QuestionOption, 'score'>;
export interface ContractQuestion {
  kind: QuestionKind;
  about: string | null;
  type: ContractType;
  placement: Placement;
  stem: string;
  options: ContractOption[];
  multi_select: boolean;
  allow_other: boolean;
  none_of_these: boolean;
  hotlines?: Hotline[];
}
export interface ContractClarification {
  rules_version: string;
  questions: ContractQuestion[];
  notice?: Clarification['notice'];
  phone_line?: Clarification['phone_line'];
}

const TYPE_OF: Record<QuestionType, ContractType> = {
  emergency: 'emergency',
  confirm_urgency: 'urgency',
  find_need: 'need',
};

/**
 * Placement (C3, Lucas 2026-12-14). Importance only ranks questions.
 * - emergency, strong danger: popup (rendered as the inline crisis card)
 * - a crisis signal is on (the list holds an emergency question): with_results
 * - the results never wait for it: with_results
 * - the search already uses its ticked guess: with_results
 * - the urgency question never blocks: with_results (Lucas 2026-12-14)
 * - any other question: before_results
 */
export function placementOf(
  q: Pick<Question, 'type' | 'importance' | 'results_first' | 'guess_used'>,
  crisisSignal = q.type === 'emergency',
): Placement {
  if (q.type === 'emergency' && q.importance === 'critical') return 'popup';
  const resultsGoFirst =
    q.type === 'confirm_urgency' || q.results_first || q.guess_used;
  return crisisSignal || resultsGoFirst ? 'with_results' : 'before_results';
}

const toContractOption = (o: QuestionOption): ContractOption => ({
  label: o.label,
  ...(o.description !== undefined && { description: o.description }),
  parameter: o.parameter,
  value: o.value,
  results_count: o.results_count ?? null,
  ...(o.preselected && { preselected: true }),
  ...(o.secondary && { secondary: true }),
  ...(o.urgency && { urgency: o.urgency }),
});

const toContractQuestion = (
  q: Question,
  crisisSignal: boolean,
): ContractQuestion => ({
  kind: q.kind,
  about: q.about,
  type: TYPE_OF[q.type],
  placement: placementOf(q, crisisSignal),
  stem: q.stem,
  options: q.options.map(toContractOption),
  multi_select: q.multi_select,
  allow_other: q.allow_other,
  none_of_these: q.none_of_these,
  ...(q.hotlines && { hotlines: q.hotlines }),
});

/** The response shape of a finalized, localized clarification. Pure. */
export function toContractClarification(
  c: Clarification,
): ContractClarification {
  const crisisSignal = c.questions.some((q) => q.type === 'emergency');
  return {
    rules_version: c.rules_version,
    questions: c.questions.map((q) => toContractQuestion(q, crisisSignal)),
    ...(c.notice && { notice: c.notice }),
    ...(c.phone_line && { phone_line: c.phone_line }),
  };
}
