import {
  isMarkedNotStorable,
  markNotStorable,
} from '../../../common/interceptors/cdn-cache-control.interceptor';
import { toContractClarification } from '../../rules/contract';
import { localizeClarification } from '../../rules/localize';
import { urgencyQuestion } from '../../rules/questions';
import { V2SearchQueryDto } from '../dto/v2-search-query.dto';
import { V2InternalAnswerDto } from '../dto/v2-search-response.dto';
import { marksOf } from '../needs-marks';
import type { InternalAnswer } from './index';
import { URGENCY } from 'src/common/urgency-codes';

type Question = V2InternalAnswerDto['clarification']['questions'][number];
export type StepRequest = Pick<V2SearchQueryDto, 'urgency' | 'crisis'>;

const isSafetyQuestion = (q: Question): boolean => Boolean(q.hotlines?.length);
const isUrgencyQuestion = (q: Question): boolean => q.type === 'urgency';
const asksWhatIsNeeded = (q: Question): boolean =>
  q.type === 'need' && q.kind !== 'broaden';
const asksArea = (q: Question): boolean => asksWhatIsNeeded(q) && !q.about;
const asksKindOfHelp = (q: Question): boolean =>
  asksWhatIsNeeded(q) && Boolean(q.about);

function urgencyQuestionFor(
  { intent, clarification }: InternalAnswer,
  locale: string,
): Question {
  const { value, state } = intent.urgency;
  const asked =
    state === 'use'
      ? urgencyQuestion(value, 'confirm')
      : urgencyQuestion(undefined, 'ask');
  const { rules_version } = clarification;
  const { questions } = toContractClarification(
    localizeClarification({ rules_version, questions: [asked] }, locale),
  );
  return questions[0] as Question;
}

function nextQuestionOf(
  answer: InternalAnswer,
  request: StepRequest,
  locale: string,
): Question | undefined {
  const { questions } = answer.clarification;
  const { urgency, crisis } = marksOf(request);
  const safety = questions.find(isSafetyQuestion);
  if (safety && urgency !== URGENCY.notSaid) return safety;
  if (!urgency && !crisis && !answer.optional_questions_off) {
    return (
      questions.find(isUrgencyQuestion) ?? urgencyQuestionFor(answer, locale)
    );
  }
  return questions.find(asksArea) ?? questions.find(asksKindOfHelp);
}

/** The answer of `clarify=step`: urgency (or danger) first, then the area, then the kind of help. */
export function withOnlyNextQuestion(
  answer: InternalAnswer,
  request: StepRequest,
  locale: string,
): InternalAnswer {
  const { notice, ...clarification } = answer.clarification;
  const next = nextQuestionOf(answer, request, locale);
  const out: InternalAnswer = {
    ...answer,
    clarification: {
      ...clarification,
      questions: next ? [next] : [],
      ...(notice && next?.type === 'need' && { notice }),
    },
  };
  return isMarkedNotStorable(answer) ? markNotStorable(out) : out;
}
