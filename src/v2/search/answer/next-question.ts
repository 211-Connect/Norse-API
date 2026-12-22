import {
  isMarkedNotStorable,
  markNotStorable,
} from '../../../common/interceptors/cdn-cache-control.interceptor';
import { V2SearchResponseDto } from '../dto/v2-search-response.dto';

type Question = V2SearchResponseDto['clarification']['questions'][number];

const isSafetyQuestion = (q: Question): boolean => Boolean(q.hotlines?.length);
const isNeedBeforeResults = (q: Question): boolean =>
  q.type === 'need' && q.placement === 'before_results';
const isUrgencyQuestion = (q: Question): boolean => q.type === 'urgency';

const IN_ORDER_OF_IMPORTANCE = [
  isSafetyQuestion,
  isNeedBeforeResults,
  isUrgencyQuestion,
];

export function nextQuestionOf(questions: Question[]): Question | undefined {
  for (const matches of IN_ORDER_OF_IMPORTANCE) {
    const found = questions.find(matches);
    if (found) return found;
  }
  return undefined;
}

export function withOnlyNextQuestion(
  answer: V2SearchResponseDto,
): V2SearchResponseDto {
  const { notice, ...clarification } = answer.clarification;
  const next = nextQuestionOf(clarification.questions);
  const out: V2SearchResponseDto = {
    ...answer,
    clarification: {
      ...clarification,
      questions: next ? [next] : [],
      ...(notice && next?.type === 'need' && { notice }),
    },
  };
  return isMarkedNotStorable(answer) ? markNotStorable(out) : out;
}
