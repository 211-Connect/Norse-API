import {
  isMarkedNotStorable,
  markNotStorable,
} from '../../../common/interceptors/cdn-cache-control.interceptor';
import { req, sig } from '../../../common/testing/v2-rules-helpers';
import { toContractClarification } from '../../rules/contract';
import { decide, finalize } from '../../rules/engine';
import { localizeClarification } from '../../rules/localize';
import type { RulesRequest, RulesSignals } from '../../rules/types';
import { V2SearchResponseDto } from '../dto/v2-search-response.dto';
import type { InternalAnswer } from './index';
import { StepRequest, withOnlyNextQuestion } from './next-question';

type Questions = V2SearchResponseDto['clarification']['questions'];

const question = (over: Record<string, unknown>) =>
  ({
    about: '',
    placement: 'with_results',
    stem: 'stem',
    options: [],
    ...over,
  }) as unknown as Questions[number];

const safety = question({
  kind: 'emergency',
  type: 'emergency',
  placement: 'popup',
  hotlines: [{ label: '988', number: '988' }],
});
const urgency = question({ kind: 'urgency_ask', type: 'urgency' });
const area = question({
  kind: 'start',
  type: 'need',
  placement: 'before_results',
});
const kindOfHelp = question({ kind: 'area', about: 'N-FOD', type: 'need' });
const broaden = question({ kind: 'broaden', type: 'need' });

type Urgency = V2SearchResponseDto['intent']['urgency'];
const NO_GUESS: Urgency = { value: 'U-X', source: 'default', state: 'drop' };

const answerWith = (
  questions: Questions,
  over: { urgency?: Urgency; optional_questions_off?: true } = {},
): InternalAnswer =>
  ({
    total: 1,
    intent: { query: 'q', needs: [], urgency: over.urgency ?? NO_GUESS },
    ...(over.optional_questions_off && { optional_questions_off: true }),
    clarification: {
      rules_version: 'r',
      questions,
      notice: { kind: 'may_not_match', text: 'pick what you need below' },
      phone_line: { label: '211', number: '211' },
    },
  }) as unknown as InternalAnswer;

const EVERY = [broaden, kindOfHelp, area, urgency, safety];
const next = (
  answer: InternalAnswer,
  request: StepRequest = {},
  locale = 'en',
) => withOnlyNextQuestion(answer, request, locale).clarification.questions[0];

describe('withOnlyNextQuestion: the order', () => {
  it('asks danger, then the area, then the kind of help, then nothing', () => {
    expect(next(answerWith(EVERY))).toBe(safety);
    expect(next(answerWith([broaden, kindOfHelp, area, urgency]))).toBe(
      urgency,
    );
    const answered = { urgency: 'U-1' as const };
    expect(next(answerWith([broaden, kindOfHelp, area]), answered)).toBe(area);
    expect(next(answerWith([broaden, kindOfHelp]), answered)).toBe(kindOfHelp);
    expect(next(answerWith([broaden]), answered)).toBeUndefined();
    expect(next(answerWith([]), answered)).toBeUndefined();
  });

  it.each([
    ['urgency U-1', { urgency: 'U-1' }],
    ['urgency U-4', { urgency: 'U-4' }],
    ['urgency U-X', { urgency: 'U-X' }],
    ['crisis no', { crisis: 'no' }],
    ['crisis unanswered', { crisis: 'unanswered' }],
  ] as [string, StepRequest][])(
    '%s ends the urgency step, also when the list still has the question',
    (_name, request) => {
      expect(next(answerWith([urgency, area]), request)).toBe(area);
      expect(next(answerWith([urgency, broaden]), request)).toBeUndefined();
    },
  );

  it('does not send the danger question again after U-X', () => {
    expect(next(answerWith(EVERY), { urgency: 'U-X' })).toBe(area);
  });

  it.each([
    ['urgency U-0', { urgency: 'U-0' }],
    ['crisis yes', { crisis: 'yes' }],
    ['crisis yes beside U-X', { crisis: 'yes', urgency: 'U-X' }],
  ] as [string, StepRequest][])('%s keeps the hotlines', (_name, request) => {
    expect(next(answerWith(EVERY), request)).toBe(safety);
  });
});

describe('withOnlyNextQuestion: an urgency question that auto leaves out', () => {
  it.each([
    ['only the area question', [area]],
    ['only broaden questions', [broaden]],
    ['no question', []],
  ])('is asked first with %s', (_name, questions) => {
    const asked = next(answerWith(questions));
    expect(asked).toEqual({
      kind: 'urgency_ask',
      about: '',
      type: 'urgency',
      placement: 'with_results',
      stem: 'How soon do you need help?',
      options: ['U-1', 'U-2', 'U-3', 'U-4'].map((value) =>
        expect.objectContaining({
          parameter: 'urgency',
          value,
          results_count: null,
        }),
      ),
      multi_select: false,
      allow_other: false,
      none_of_these: false,
    });
  });

  it('confirms the guess that the search already uses', () => {
    const asked = next(
      answerWith([area], {
        urgency: { value: 'U-2', source: 'inferred', state: 'use' },
      }),
    );
    expect(asked.kind).toBe('urgency_confirm');
    expect(
      asked.options.filter((o) => o.preselected).map((o) => o.value),
    ).toEqual(['U-2']);
  });

  it('speaks the language of the request', () => {
    const english = next(answerWith([area]));
    const spanish = next(answerWith([area]), {}, 'es');
    expect(spanish.kind).toBe('urgency_ask');
    expect(spanish.stem).not.toBe(english.stem);
    expect(spanish.options[0].label).not.toBe(english.options[0].label);
  });

  it('is not asked where optional questions are off', () => {
    const off = { optional_questions_off: true as const };
    expect(next(answerWith([], off))).toBeUndefined();
    expect(next(answerWith([safety], off))).toBe(safety);
  });
});

describe('withOnlyNextQuestion: the rest of the answer', () => {
  it('keeps the notice only with a need question', () => {
    const clarificationOf = (questions: Questions, request: StepRequest) =>
      withOnlyNextQuestion(answerWith(questions), request, 'en').clarification;
    const kept = clarificationOf([area], { urgency: 'U-1' });
    expect(kept.notice).toEqual({
      kind: 'may_not_match',
      text: 'pick what you need below',
    });
    expect(kept.phone_line).toEqual({ label: '211', number: '211' });
    for (const [questions, request] of [
      [[safety, area], {}],
      [[area], {}],
      [[broaden], { urgency: 'U-1' }],
    ] as [Questions, StepRequest][]) {
      const dropped = clarificationOf(questions, request);
      expect(dropped).not.toHaveProperty('notice');
      expect(dropped.phone_line).toEqual({ label: '211', number: '211' });
    }
  });

  it('does not change the input', () => {
    const answer = answerWith([safety, area, broaden]);
    const before = JSON.stringify(answer);
    withOnlyNextQuestion(answer, { urgency: 'U-X' }, 'en');
    withOnlyNextQuestion(answer, {}, 'en');
    expect(JSON.stringify(answer)).toBe(before);
  });

  it('carries the not-storable mark over', () => {
    const marked = markNotStorable(answerWith([safety]));
    const stepOf = (answer: InternalAnswer) =>
      withOnlyNextQuestion(answer, { urgency: 'U-X' }, 'en');
    expect(isMarkedNotStorable(stepOf(marked))).toBe(true);
    expect(isMarkedNotStorable(stepOf(answerWith([safety])))).toBe(false);
  });
});

describe('a conversation on real engine answers', () => {
  const danger = {
    emergency: { status: 'ok' as const, score: 0.9, floor_hit: false },
  };
  const FOOD = { 'N-FOD': 0.99 };
  const FOOD_BANK = { 'N-FOD': 0.99, 'N-FOD-02': 1 };
  const DENTIST = { 'N-HLT': 0.99, 'N-HLT-05': 1 };

  const answerOf = (
    request: Partial<RulesRequest>,
    signals: RulesSignals,
  ): InternalAnswer => {
    const decision = decide(req(request), signals);
    const by_code = Object.fromEntries(decision.count_codes.map((c) => [c, 5]));
    const counts = { total: 10, by_code, urgent: 3 };
    const { questions } = toContractClarification(
      localizeClarification(finalize(decision, { counts }), 'en'),
    );
    return answerWith(questions as Questions, { urgency: decision.urgency });
  };

  const conversation = (
    query: string,
    signals: RulesSignals,
    urgencyAnswer: RulesRequest['urgency'],
    needs: string[],
  ): string[] => {
    const request: Partial<RulesRequest> = { query, needs: [] };
    const picks = [...needs];
    const asked: string[] = [];
    while (asked.length < 6) {
      const question = next(answerOf(request, signals), {
        urgency: request.urgency,
      });
      if (!question) return asked;
      asked.push(question.kind);
      if (question.type === 'need')
        request.needs = [...(request.needs ?? []), picks.shift() as string];
      else request.urgency = urgencyAnswer;
    }
    return asked;
  };

  it.each([
    [
      'help',
      sig({}, danger),
      ['N-FOD', 'N-FOD-02'],
      ['emergency', 'start', 'area'],
    ],
    ['hello', sig(), ['N-FOD', 'N-FOD-02'], ['urgency_ask', 'start', 'area']],
    ['food', sig(FOOD), ['N-FOD-02'], ['urgency_ask', 'area']],
    ['food bank', sig(FOOD_BANK), [], ['urgency_ask']],
    ['dentist', sig(DENTIST), [], ['urgency_ask']],
  ] as [string, RulesSignals, string[], string[]][])(
    '%s: urgency, area, kind of help, then nothing, for an answer and for a skip',
    (query, signals, needs, kinds) => {
      for (const urgencyAnswer of ['U-1', 'U-3', 'U-4', 'U-X'] as const) {
        expect(conversation(query, signals, urgencyAnswer, needs)).toEqual(
          kinds,
        );
      }
    },
  );
});
