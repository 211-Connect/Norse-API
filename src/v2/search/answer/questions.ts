import type { ContractQuestion, Placement } from '../../rules/contract';
import { needName } from '../../rules/localize';
import type { QuestionKind } from '../../rules/types';
import type { V2AnswerQuestionDto } from './answer.dto';

export const ANSWER_QUESTION_KINDS = [
  'emergency',
  'urgency',
  'narrow',
  'broaden',
] as const;
export type AnswerQuestionKind = (typeof ANSWER_QUESTION_KINDS)[number];

export const QUESTION_LEVELS = [1, 2, 3] as const;
export type QuestionLevel = (typeof QUESTION_LEVELS)[number];

type AskedQuestion = Pick<ContractQuestion, 'kind' | 'about' | 'placement'>;

const ANSWER_KIND: Record<QuestionKind, AnswerQuestionKind> = {
  emergency: 'emergency',
  urgency_ask: 'urgency',
  urgency_confirm: 'urgency',
  start: 'narrow',
  spread: 'narrow',
  no_match: 'narrow',
  area: 'narrow',
  broaden: 'broaden',
};

const LEVEL: Record<
  AnswerQuestionKind,
  (placement: Placement) => QuestionLevel
> = {
  emergency: (placement) => (placement === 'popup' ? 1 : 2),
  urgency: () => 2,
  narrow: (placement) => (placement === 'before_results' ? 2 : 3),
  broaden: () => 3,
};

/** What a question asks and how much it matters: the part a client branches on. */
export function questionMeaningOf({ kind, about, placement }: AskedQuestion): {
  kind: AnswerQuestionKind;
  about: string | null;
  level: QuestionLevel;
} {
  const answerKind = ANSWER_KIND[kind];
  return {
    kind: answerKind,
    about: about || null,
    level: LEVEL[answerKind](placement),
  };
}

export function toAnswerQuestion(
  question: ContractQuestion,
  locale?: string,
): V2AnswerQuestionDto {
  const { kind: _kind, about: _about, type, placement, ...shown } = question;
  void [_kind, _about, type, placement];
  const { kind, about, level } = questionMeaningOf(question);
  return {
    kind,
    about: about && { code: about, name: needName(about, locale) },
    level,
    ...shown,
  };
}
