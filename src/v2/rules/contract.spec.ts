import { readFileSync } from 'fs';
import { join } from 'path';
import {
  placementOf,
  QUESTION_KINDS,
  toContractClarification,
} from './contract';
import { questionKey, req, sig } from '../../common/testing/v2-rules-helpers';
import { DEFAULT_HOTLINES, PHONE_LINE, STEMS } from './config';
import { decide, finalize } from './engine';
import { localizeClarification } from './localize';
import {
  ANSWER_QUESTION_KINDS,
  toAnswerQuestion,
} from '../search/answer/questions';
import type {
  Clarification,
  Question,
  QuestionImportance,
  QuestionKind,
  RulesRequest,
  RulesSignals,
} from './types';

const q = (
  over: Partial<Question> & Pick<Question, 'id' | 'type'>,
): Question => ({
  kind: 'start',
  about: null,
  importance: 'high',
  value: 0.5,
  priority: 1.5,
  uncertainty: 0.4,
  reason: 'no_need',
  step: 2,
  stem: 'stem',
  options: [
    {
      label: 'A',
      parameter: 'needs',
      value: 'N-HOU',
      results_count: 4,
      score: 0.9,
    },
    {
      label: 'B',
      parameter: 'needs',
      value: 'N-FOD',
      results_count: null,
      score: 0.5,
    },
  ],
  multi_select: true,
  allow_other: true,
  none_of_these: true,
  ...over,
});
const emergencyQ = (importance: QuestionImportance): Question =>
  q({
    id: 'emergency',
    type: 'emergency',
    importance,
    reason: 'emergency_band',
    step: 0,
    stem: STEMS.urgencyAsk,
    options: [
      { label: 'Yes', parameter: 'urgency', value: 'U-0', results_count: null },
    ],
    multi_select: false,
    allow_other: false,
    none_of_these: false,
    hotlines: DEFAULT_HOTLINES,
  });
const clar = (...questions: Question[]): Clarification => ({
  rules_version: 'v',
  questions,
});

describe('question contract v2: mapping rows', () => {
  type In = Parameters<typeof placementOf>[0];
  const rows: [string, In, string][] = [
    [
      'danger, strong band',
      { type: 'emergency', importance: 'critical' },
      'popup',
    ],
    [
      'danger, soft band: a crisis signal, so beside the results',
      { type: 'emergency', importance: 'high' },
      'with_results',
    ],
    [
      'need question with no pre-tick (start, spread, area, no_match)',
      { type: 'find_need', importance: 'high' },
      'before_results',
    ],
    [
      'likely kind with no pre-tick (C3)',
      { type: 'find_need', importance: 'medium' },
      'before_results',
    ],
    [
      'urgency never blocks, also when the model is unsure of it',
      { type: 'confirm_urgency', importance: 'high' },
      'with_results',
    ],
    [
      'broaden: the search already uses its ticked guess',
      { type: 'find_need', importance: 'low', guess_used: true },
      'with_results',
    ],
    [
      'urgency the search already uses',
      { type: 'confirm_urgency', importance: 'medium', guess_used: true },
      'with_results',
    ],
    [
      'the results never wait (no spread, named organization, past the cap)',
      { type: 'find_need', importance: 'high', results_first: true },
      'with_results',
    ],
    [
      'strong danger stays the inline crisis card',
      { type: 'emergency', importance: 'critical', results_first: true },
      'popup',
    ],
  ];
  it.each(rows)('%s', (_n, input, placement) => {
    expect(placementOf(input)).toBe(placement);
  });

  it('emits secondary only for flagged options', () => {
    const out = toContractClarification(
      clar(
        q({
          id: 'area:N-FOD',
          type: 'find_need',
          options: [
            { label: 'a', parameter: 'needs', value: 'N-FOD-01' },
            {
              label: 'b',
              parameter: 'needs',
              value: 'N-FOD-02',
              secondary: true,
            },
          ],
        }),
      ),
    );
    expect(out.questions[0].options.map((o) => o.secondary)).toEqual([
      undefined,
      true,
    ]);
    expect(out.questions[0].options[0]).not.toHaveProperty('secondary');
  });

  it('maps the type names', () => {
    const out = toContractClarification(
      clar(
        q({ id: 'urgency_today', type: 'confirm_urgency' }),
        q({ id: 'start', type: 'find_need' }),
      ),
    );
    expect(out.questions.map((x) => x.type)).toEqual(['urgency', 'need']);
  });

  it('removes importance, priority, value, uncertainty, reason, step and option score', () => {
    const [out] = toContractClarification(
      clar(q({ id: 'start', type: 'find_need' })),
    ).questions;
    for (const k of [
      'importance',
      'priority',
      'value',
      'uncertainty',
      'reason',
      'step',
    ]) {
      expect(out).not.toHaveProperty(k);
    }
    for (const o of out.options) expect(o).not.toHaveProperty('score');
    expect(out.options.map((o) => o.results_count)).toEqual([4, null]);
  });

  it('keeps an option description; an option without one has no key', () => {
    const question = q({ id: 'start', type: 'find_need' });
    question.options[0].description = 'Rent and shelter';
    const [out] = toContractClarification(clar(question)).questions;
    expect(out.options[0].description).toBe('Rent and shelter');
    expect(out.options[1]).not.toHaveProperty('description');
  });
});

describe('question contract v2: hotlines', () => {
  it('pass through on the danger question; absent elsewhere', () => {
    const out = toContractClarification(
      clar(emergencyQ('critical'), q({ id: 'start', type: 'find_need' })),
    );
    expect(out.questions[0].hotlines).toEqual(DEFAULT_HOTLINES);
    expect(out.questions[1]).not.toHaveProperty('hotlines');
  });
});

describe('question contract v2: the rest of the clarification', () => {
  it('keeps notice, phone_line and rules_version', () => {
    const c = {
      ...clar(),
      notice: { kind: 'may_not_match' as const, text: 'n' },
      phone_line: { label: 'Call 211', number: '211' },
    };
    expect(toContractClarification(c)).toEqual(c);
  });
  it('a new engine field never reaches the response', () => {
    const c = { ...clar(), engine_only: 1 };
    const leaky = { ...q({ id: 'a', type: 'find_need' }), engine_only: 1 };
    Object.assign(leaky.options[0], { engine_only: 1 });
    c.questions = [leaky];
    const out = toContractClarification(c);
    expect(JSON.stringify(out)).not.toContain('engine_only');
    expect(Object.keys(out)).toEqual(['rules_version', 'questions']);
  });
  it('the danger flag of the engine never reaches the response', () => {
    const d = decide(
      req(),
      sig({}, { emergency: { status: 'ok', score: 0.9, floor_hit: false } }),
    );
    expect(d.danger_on).toBe(true);
    const out = toContractClarification(
      finalize(d, { counts: { total: 10, by_code: null } }),
    );
    expect(JSON.stringify(out)).not.toContain('danger_on');
    expect(Object.keys(out).sort()).toEqual(
      ['questions', 'rules_version']
        .concat(
          Object.keys(out).filter((k) => ['notice', 'phone_line'].includes(k)),
        )
        .sort(),
    );
  });
  it('does not change its input', () => {
    const c = clar(emergencyQ('critical'), q({ id: 'a', type: 'find_need' }));
    const before = JSON.stringify(c);
    toContractClarification(c);
    expect(JSON.stringify(c)).toBe(before);
  });
  it('R5: the notice and the phone line come with the question they point to', () => {
    const out = toContractClarification(
      finalize(decide(req({ query: 'x', content_words: ['x'] }), sig({})), {
        counts: { total: 10, by_code: null },
        match: 'none',
      }),
    );
    expect(out.questions.map((x) => [questionKey(x), x.placement])).toEqual([
      ['start', 'before_results'],
    ]);
    expect(out.notice?.text).toBe(STEMS.notice);
    expect(out.phone_line).toEqual(PHONE_LINE);
  });
});

describe('question contract v2: kind and about replace the id', () => {
  const asked: Question[] = [
    q({ id: 'emergency', type: 'emergency', kind: 'emergency' }),
    q({ id: 'urgency_ask', type: 'confirm_urgency', kind: 'urgency_ask' }),
    q({
      id: 'urgency_confirm',
      type: 'confirm_urgency',
      kind: 'urgency_confirm',
    }),
    q({ id: 'start', type: 'find_need', kind: 'start' }),
    q({ id: 'spread', type: 'find_need', kind: 'spread' }),
    q({ id: 'no_match', type: 'find_need', kind: 'no_match' }),
    q({ id: 'area:N-FOD', type: 'find_need', kind: 'area', about: 'N-FOD' }),
    q({
      id: 'broaden:N-HOU-02',
      type: 'find_need',
      kind: 'broaden',
      about: 'N-HOU',
    }),
    q({ id: 'broaden:N-HOU', type: 'find_need', kind: 'broaden' }),
  ];
  const out = toContractClarification(clar(...asked)).questions;

  it('no question in the response has an id', () => {
    for (const x of out) expect(x).not.toHaveProperty('id');
  });

  it('every question has a kind and an about that is always a string, "" when it has no subject', () => {
    for (const x of out) {
      expect(typeof x.kind).toBe('string');
      expect(typeof x.about).toBe('string');
    }
    expect(out.filter((x) => x.about === '').map((x) => x.kind)).toContain(
      'emergency',
    );
    expect(out.find((x) => x.kind === 'area').about).toBe('N-FOD');
  });

  it('kind and about alone tell every question apart', () => {
    const keys = out.map((x) => `${x.kind}|${x.about}`);
    expect(new Set(keys).size).toBe(asked.length);
  });

  it('the engine id never reaches the response, even inside another field', () => {
    expect(JSON.stringify(out)).not.toMatch(/"id"/);
  });
});

describe('question contract v2: kind and about from the real engine', () => {
  const foodBank = { 'N-FOD': 0.99, 'N-FOD-02': 1 };
  const askedBy = (scores: Record<string, number>, match: 'spread' | 'none') =>
    toContractClarification(
      finalize(decide(req(), sig(scores)), {
        counts: { total: 10, by_code: null },
        match,
      }),
    ).questions;
  const all = [
    ...askedBy({}, 'none'),
    ...askedBy({ 'N-FOD': 0.4, 'N-HOU': 0.4 }, 'spread'),
    ...askedBy(foodBank, 'spread'),
  ];

  it('every question the engine asks has no id, a kind and an about', () => {
    expect(all.length).toBeGreaterThan(0);
    for (const x of all) {
      expect(x).not.toHaveProperty('id');
      expect(QUESTION_KINDS).toContain(x.kind);
      expect(x.about).toMatch(/^(N-[A-Z]{3})?$/);
    }
  });

  it('an area question is about its Tier 1 area', () => {
    const area = all.filter((x) => x.kind === 'area');
    for (const x of area) expect(x.about).toMatch(/^N-[A-Z]{3}$/);
  });
});

const emergencySignal = (score: number) => ({
  emergency: { status: 'ok' as const, score, floor_hit: false },
});
const answered = (
  request: Partial<RulesRequest>,
  signals: RulesSignals,
  lang = 'en',
) => {
  const counts = { total: 10, by_code: null, urgent: 3 };
  const decision = decide(req(request), signals);
  return toContractClarification(
    localizeClarification(finalize(decision, { counts }), lang),
  ).questions;
};
const answerQuestions = (...asked: Parameters<typeof answered>) =>
  answered(...asked).map((x) => toAnswerQuestion(x, asked[2]));
const engineAnswers = [
  answerQuestions({}, sig()),
  answerQuestions({}, sig({ 'N-FOD': 0.9, 'N-HOU': 0.8 })),
  answerQuestions({ needs: ['N-HOU'] }, sig({ 'N-HOU': 0.9 })),
  answerQuestions({}, sig({}, emergencySignal(0.9))),
  answerQuestions({}, sig({}, emergencySignal(0.3))),
  answerQuestions(
    { needs: ['N-HOU'] },
    sig({ 'N-FOD': 0.5, 'N-HOU': 0.9 }, emergencySignal(0.25)),
  ),
  answerQuestions({}, sig({ 'N-FOD': 0.9 }, emergencySignal(0.3)), 'es'),
  answerQuestions({ urgency: 'U-0' }, sig({ 'N-FOD': 0.9 })),
];
const page = readFileSync(
  join(__dirname, '../../../docs/v2-answer-contract.md'),
  'utf8',
);
const openapi = JSON.parse(
  readFileSync(
    join(__dirname, '../../../docs/openapi/v2-search.openapi.json'),
    'utf8',
  ),
);
const described = (schema: string, property: string): string =>
  openapi.components.schemas[schema].properties[property].description;

describe('client promise 1: hotlines mark the safety question, always first', () => {
  it('holds for every engine answer', () => {
    const withHotlines = engineAnswers.filter((questions) =>
      questions.some((x) => x.hotlines),
    );
    expect(withHotlines.length).toBeGreaterThanOrEqual(4);
    expect(withHotlines.some((questions) => questions.length > 1)).toBe(true);
    for (const questions of engineAnswers) {
      questions.forEach((x, index) => {
        expect(Boolean(x.hotlines?.length)).toBe(x.kind === 'emergency');
        if (x.hotlines) expect(index).toBe(0);
      });
    }
  });

  it('is written in the contract page and the OpenAPI text', () => {
    expect(page).toContain('always `questions[0]`');
    expect(described('V2AnswerQuestionDto', 'hotlines')).toContain(
      'always `questions[0]`',
    );
    expect(page).toContain('never skipped, also at level 3');
    expect(described('V2AnswerQuestionDto', 'level')).toContain(
      'never skipped, also at level 3',
    );
  });
});

describe('level of the questions the engine asks', () => {
  it('nothing blocks the results next to a danger question', () => {
    const inDanger = engineAnswers.filter((questions) => questions[0].hotlines);
    const beside = inDanger.flatMap((questions) => questions.slice(1));
    expect(beside.map((x) => x.kind)).toContain('narrow');
    for (const x of beside) expect(x.level).toBe(3);
  });

  it('at most one narrow question asks to go before the results', () => {
    const first = engineAnswers.map(
      (questions) =>
        questions.filter((x) => x.kind === 'narrow' && x.level === 2).length,
    );
    expect(Math.max(...first)).toBe(1);
  });

  it('a strong danger sign is level 1, a weaker one level 3', () => {
    const levelAt = (score: number) =>
      answerQuestions({}, sig({}, emergencySignal(score)))[0];
    expect(levelAt(0.9)).toMatchObject({ kind: 'emergency', level: 1 });
    expect(levelAt(0.3)).toMatchObject({ kind: 'emergency', level: 3 });
  });

  it('no question carries type or placement', () => {
    for (const x of engineAnswers.flat()) {
      expect(x).not.toHaveProperty('type');
      expect(x).not.toHaveProperty('placement');
    }
  });
});

describe('client promise 2: stem, labels and parameter=value show any question', () => {
  const accepted: string[] = openapi.paths['/v2/search'].get.parameters.map(
    (x: { name: string }) => x.name,
  );

  it('holds for every engine answer', () => {
    const questions = engineAnswers.flat();
    expect(new Set(questions.map((x) => x.kind))).toEqual(
      new Set(['emergency', 'urgency', 'narrow']),
    );
    for (const question of questions) {
      expect(question.stem).toBeTruthy();
      for (const option of question.options) {
        expect(option.label).toBeTruthy();
        expect(accepted).toContain(option.parameter);
        expect(option.value).toBeTruthy();
      }
    }
  });

  it('is written in the contract page and the OpenAPI text', () => {
    const promise = 'without knowing its `kind`';
    expect(page).toContain(promise);
    expect(described('V2SearchAnswerDto', 'questions')).toContain(promise);
    expect(page).toContain('never skips a question with `hotlines`');
    expect(described('V2AnswerQuestionDto', 'kind')).toContain(
      'never skips a question with `hotlines`',
    );
  });
});

describe('client promise 3: kind can get new values', () => {
  it('passes a new kind through with everything a client shows', () => {
    const added = q({
      id: 'added',
      type: 'find_need',
      kind: 'added_later' as QuestionKind,
    });
    const [out] = toContractClarification(
      localizeClarification(clar(added), 'es'),
    ).questions;
    expect(out.kind).toBe('added_later');
    expect(out.stem).toBeTruthy();
    expect(out.options.every((o) => o.label)).toBe(true);
    expect(out.options.map((o) => [o.parameter, o.value])).toEqual([
      ['needs', 'N-HOU'],
      ['needs', 'N-FOD'],
    ]);
  });

  it('is written in the contract page and the OpenAPI text', () => {
    expect(page).toContain('`kind` can get new values');
    expect(described('V2AnswerQuestionDto', 'kind')).toContain(
      'can get new values',
    );
  });

  it('leaves kind open and lists the values in the code', () => {
    const schema =
      openapi.components.schemas.V2AnswerQuestionDto.properties.kind;
    expect(schema.type).toBe('string');
    expect(schema).not.toHaveProperty('enum');
    const list = ANSWER_QUESTION_KINDS.map((value) => `\`${value}\``).join(
      ', ',
    );
    expect(schema.description).toContain(`Known values: ${list}.`);
  });
});
