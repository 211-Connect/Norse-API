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
import { nextQuestionOf, withOnlyNextQuestion } from './next-question';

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
const needFirst = question({
  kind: 'start',
  type: 'need',
  placement: 'before_results',
});
const urgency = question({ kind: 'urgency_ask', type: 'urgency' });
const needBeside = question({ kind: 'area', type: 'need' });
const broaden = question({ kind: 'broaden', type: 'need' });

const answerWith = (questions: Questions): V2SearchResponseDto =>
  ({
    total: 1,
    clarification: {
      rules_version: 'r',
      questions,
      notice: { kind: 'may_not_match', text: 'pick what you need below' },
      phone_line: { label: '211', number: '211' },
    },
  }) as unknown as V2SearchResponseDto;

describe('nextQuestionOf', () => {
  it('takes the safety question first, wherever it is', () => {
    expect(nextQuestionOf([broaden, urgency, needFirst, safety])).toBe(safety);
  });

  it('takes the need question before results over urgency', () => {
    expect(nextQuestionOf([urgency, broaden, needFirst])).toBe(needFirst);
  });

  it('takes urgency when no need question waits before results', () => {
    expect(nextQuestionOf([needBeside, broaden, urgency])).toBe(urgency);
  });

  it('gives nothing for broaden questions only', () => {
    expect(nextQuestionOf([broaden])).toBeUndefined();
    expect(
      withOnlyNextQuestion(answerWith([broaden])).clarification.questions,
    ).toEqual([]);
  });

  it('gives nothing for need questions beside results only', () => {
    expect(nextQuestionOf([needBeside])).toBeUndefined();
    expect(
      withOnlyNextQuestion(answerWith([needBeside])).clarification.questions,
    ).toEqual([]);
  });
});

describe('withOnlyNextQuestion', () => {
  it('keeps the question object unchanged', () => {
    const out = withOnlyNextQuestion(answerWith([urgency, needFirst]));
    expect(out.clarification.questions).toHaveLength(1);
    expect(out.clarification.questions[0]).toBe(needFirst);
  });

  it('keeps the notice only with a need question', () => {
    const kept = withOnlyNextQuestion(answerWith([needFirst])).clarification;
    expect(kept.notice).toEqual({
      kind: 'may_not_match',
      text: 'pick what you need below',
    });
    for (const questions of [[safety, needFirst], [urgency], [broaden]]) {
      const dropped = withOnlyNextQuestion(answerWith(questions)).clarification;
      expect(dropped).not.toHaveProperty('notice');
      expect(dropped.phone_line).toEqual({ label: '211', number: '211' });
    }
    expect(kept.phone_line).toEqual({ label: '211', number: '211' });
  });

  it('does not change the input', () => {
    const answer = answerWith([urgency, safety, broaden]);
    const before = JSON.stringify(answer);
    withOnlyNextQuestion(answer);
    expect(JSON.stringify(answer)).toBe(before);
  });

  it('carries the not-storable mark over', () => {
    const marked = markNotStorable(answerWith([safety]));
    expect(isMarkedNotStorable(withOnlyNextQuestion(marked))).toBe(true);
    expect(
      isMarkedNotStorable(withOnlyNextQuestion(answerWith([safety]))),
    ).toBe(false);
  });
});

const fullList = (
  request: Partial<RulesRequest>,
  signals: RulesSignals,
): Questions => {
  const decision = decide(req(request), signals);
  const by_code = Object.fromEntries(decision.count_codes.map((c) => [c, 5]));
  const counts = { total: 10, by_code, urgent: 3 };
  return toContractClarification(
    localizeClarification(
      finalize(decision, { counts, match: 'spread' }),
      'en',
    ),
  ).questions as Questions;
};
const kindsOf = (questions: Questions) => questions.map((q) => q.kind);

describe('nextQuestionOf on real engine answers', () => {
  const danger = {
    emergency: { status: 'ok' as const, score: 0.9, floor_hit: false },
  };
  const foodBank = { 'N-FOD': 0.99, 'N-FOD-02': 1 };
  const dentist = { 'N-HLT': 0.99, 'N-HLT-05': 1 };
  const sureUrgency = { urgency: { level: 'U-2' as const, score: 0.97 } };
  const picked = { needs: ['N-FOD-02'] };

  it('a danger signal gives the emergency question with hotlines', () => {
    const list = fullList({ query: 'help' }, sig({}, danger));
    expect(kindsOf(list)).toEqual(expect.arrayContaining(['emergency']));
    expect(list.length).toBeGreaterThan(1);
    const next = nextQuestionOf(list);
    expect(next.kind).toBe('emergency');
    expect(next.hotlines?.length).toBeGreaterThan(0);
  });

  it('the same danger signal with urgency U-1 gives start', () => {
    const list = fullList({ query: 'help', urgency: 'U-1' }, sig({}, danger));
    expect(kindsOf(list)).toContain('start');
    expect(kindsOf(list)).not.toContain('emergency');
    expect(nextQuestionOf(list).kind).toBe('start');
  });

  it.each([
    ['urgency_ask', sig(foodBank)],
    ['urgency_confirm', sig(foodBank, sureUrgency)],
  ])('a picked need with no urgency sent gives %s', (kind, signals) => {
    const list = fullList(picked, signals);
    expect(kindsOf(list)).toContain(kind);
    expect(nextQuestionOf(list).kind).toBe(kind);
  });

  it.each([
    ['an urgency sent', { urgency: 'U-2' as const }],
    ['the urgency question skipped (U-X)', { urgency_skipped: true }],
  ])('a picked need with %s gives no question', (_name, request) => {
    const list = fullList({ ...picked, ...request }, sig(foodBank));
    expect(kindsOf(list)).toEqual(['broaden']);
    expect(nextQuestionOf(list)).toBeUndefined();
  });

  it('a sure need with only urgency and broaden questions gives urgency', () => {
    const list = fullList({}, sig(dentist));
    expect(kindsOf(list).sort()).toEqual(['broaden', 'urgency_ask']);
    expect(nextQuestionOf(list).kind).toBe('urgency_ask');
  });

  it('a sure need with an urgency already sent gives no question', () => {
    const list = fullList({ urgency: 'U-2' }, sig(dentist));
    expect(kindsOf(list)).toEqual(['broaden']);
    expect(nextQuestionOf(list)).toBeUndefined();
  });
});
