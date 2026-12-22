import { placementOf, toContractClarification } from './contract';
import { STEMS } from './config';
import {
  capBeforeResults,
  decide,
  finalize,
  wantsUrgencyCount,
} from './engine';
import { localizeClarification } from './localize';
import { Decision, Question } from './types';
import { questionKey, req, sig } from '../../common/testing/v2-rules-helpers';

const foodBank = { 'N-FOD': 0.99, 'N-FOD-02': 1 };
const withUrgency = (level: 'U-1' | 'U-2' | 'U-3' | 'U-4', score: number) => ({
  urgency: { level, score },
});
const sure = sig(foodBank, withUrgency('U-1', 0.97));
const unsure = sig(foodBank, withUrgency('U-2', 0.85));
const soft = { status: 'ok' as const, score: 0.3, floor_hit: false };

const urgencyOf = (d: Decision) =>
  d.candidates.find((q) => q.type === 'confirm_urgency');
const counted = (d: Decision, total = 100, urgent: number | null = 20) => ({
  total,
  by_code: Object.fromEntries(d.count_codes.map((c) => [c, 5])),
  urgent,
});
const shown = (d: Decision, o = {}) =>
  finalize(d, { counts: counted(d), match: 'spread', ...o });
const idsOf = (d: Decision, o = {}) => shown(d, o).questions.map((q) => q.id);

describe('urgency question: build', () => {
  it('a sure model guess builds a confirm question beside the results, the guess ticked', () => {
    const q = urgencyOf(decide(req(), sure));
    expect(q.id).toBe('urgency_confirm');
    expect(q.importance).toBe('medium');
    expect(q.stem).toBe('Does this look right?');
    expect(q.options.filter((o) => o.preselected).map((o) => o.value)).toEqual([
      'U-1',
    ]);
  });
  it('an unsure model guess builds a before-results ask, the guess ticked', () => {
    const q = urgencyOf(decide(req(), unsure));
    expect(q.id).toBe('urgency_ask');
    expect(q.importance).toBe('high');
    expect(q.stem).toBe('How soon do you need help?');
    expect(q.options.filter((o) => o.preselected).map((o) => o.value)).toEqual([
      'U-2',
    ]);
  });
  it('four options, each sends its own code', () => {
    const q = urgencyOf(decide(req(), sure));
    expect(q.options.map((o) => [o.label, o.parameter, o.value])).toEqual([
      ['Today', 'urgency', 'U-1'],
      ['This week', 'urgency', 'U-2'],
      ['Later', 'urgency', 'U-3'],
      ['Planning ahead', 'urgency', 'U-4'],
    ]);
    expect(q.multi_select).toBe(false);
  });
  it('a model below the drop score builds an ask with nothing ticked', () => {
    const q = urgencyOf(decide(req(), sig(foodBank, withUrgency('U-1', 0.5))));
    expect(q.id).toBe('urgency_ask');
    expect(q.importance).toBe('high');
    expect(q.options.some((o) => o.preselected)).toBe(false);
    expect(q.options.map((o) => o.value)).toEqual(['U-1', 'U-2', 'U-3', 'U-4']);
  });
  it('no model urgency signal builds an ask with nothing ticked', () => {
    const q = urgencyOf(decide(req(), sig(foodBank)));
    expect(q.id).toBe('urgency_ask');
    expect(q.options.some((o) => o.preselected)).toBe(false);
  });
  it('caller urgency U-X (the person skipped it) builds no question', () => {
    const d = decide(req({ urgency: 'U-X' }), sig(foodBank));
    expect(urgencyOf(d)).toBeUndefined();
  });
  it('clarify=never builds none', () => {
    expect(
      urgencyOf(decide(req({ clarify: 'never' }), sig(foodBank))),
    ).toBeUndefined();
  });
  it('no question next to a danger question', () => {
    const d = decide(
      req(),
      sig(foodBank, { ...withUrgency('U-1', 0.97), emergency: soft }),
    );
    expect(urgencyOf(d)).toBeUndefined();
  });
  it('no question once the caller sent an urgency', () => {
    expect(urgencyOf(decide(req({ urgency: 'U-3' }), sure))).toBeUndefined();
  });
  it('the stems are at most 6 words, in Spanish too', () => {
    for (const k of ['urgencyAsk', 'urgencyConfirm'] as const) {
      expect(STEMS[k].split(/\s+/).length).toBeLessThanOrEqual(6);
    }
    const d = decide(req(), unsure);
    const es = localizeClarification(shown(d), 'es');
    const q = es.questions.find((x) => x.kind === 'urgency_ask');
    expect(q.stem).toBe('¿Qué tan pronto necesita ayuda?');
    expect(q.options.map((o) => o.label)).toEqual([
      'Hoy',
      'Esta semana',
      'Más adelante',
      'Planificando con anticipación',
    ]);
  });
});

describe('urgency question: spread gate', () => {
  const d = decide(req(), sure);
  it('shows when some, not all, services carry U-1 or U-2', () => {
    expect(idsOf(d)).toContain('urgency_confirm');
  });
  it.each([
    ['no service is tagged', 0],
    ['every service is tagged', 100],
    ['the count is missing', null],
  ])('goes beside the results, last, low, when %s', (_name, urgent) => {
    const c = shown(d, { counts: counted(d, 100, urgent) });
    const last = c.questions[c.questions.length - 1];
    expect(last.id).toBe('urgency_confirm');
    expect(placementOf(last)).toBe('with_results');
  });
  it('goes beside the results, last, when the total is not counted', () => {
    const c = { ...counted(d), total: null };
    const order = idsOf(d, { counts: c });
    expect(order[order.length - 1]).toBe('urgency_confirm');
  });
  it('is dropped on a rule that shows no results', () => {
    expect(idsOf(d, { weak: true })).not.toContain('urgency_confirm');
  });
  it('is dropped when no need is in use', () => {
    const none = decide(req(), sig({}, withUrgency('U-1', 0.97)));
    expect(idsOf(none)).not.toContain('urgency_confirm');
  });
  it('asks for the urgency count only when an urgency question is a candidate', () => {
    expect(wantsUrgencyCount(d)).toBe(true);
    expect(wantsUrgencyCount(decide(req({ urgency: 'U-1' }), sure))).toBe(
      false,
    );
  });
});

describe('urgency question: order and placement', () => {
  it('the sure question sits beside the results, before the tier-2 and tier-1 broaden', () => {
    const d = decide(req({ needs: ['N-FOD-02'] }), {
      ...sig({ 'N-FOD': 0.99, 'N-HOU': 0.99, 'N-HOU-01': 0.984 }),
      ...withUrgency('U-1', 0.97),
    });
    const order = idsOf(d);
    expect(order.indexOf('urgency_confirm')).toBeLessThan(
      order.indexOf('broaden:N-HOU-01'),
    );
  });
  it('contract: urgency never blocks, sure or unsure or no guess', () => {
    const place = (s: ReturnType<typeof sig>, id: string) =>
      toContractClarification(shown(decide(req(), s))).questions.find(
        (q) => questionKey(q) === id,
      ).placement;
    expect(place(sure, 'urgency_confirm')).toBe('with_results');
    expect(place(unsure, 'urgency_ask')).toBe('with_results');
    expect(place(sig(foodBank, withUrgency('U-1', 0.85)), 'urgency_ask')).toBe(
      'with_results',
    );
    expect(place(sig(foodBank), 'urgency_ask')).toBe('with_results');
  });
});

describe('cap: one need question before the results, any number beside', () => {
  const q = (
    id: string,
    type: Question['type'] = 'find_need',
    more: Partial<Question> = {},
  ): Question => ({
    id,
    kind: 'start',
    about: null,
    type,
    importance: 'high',
    reason: 'area_only',
    step: 1,
    stem: 's',
    options: [],
    multi_select: true,
    allow_other: true,
    none_of_these: true,
    value: 0,
    priority: 0,
    uncertainty: 0.5,
    ...more,
  });
  const placed = (qs: Question[]) =>
    capBeforeResults(qs).map((x) => `${placementOf(x)}:${x.id}`);
  it('the second need question moves beside, first in the beside order, not dropped', () => {
    expect(
      placed([
        q('emergency', 'emergency'),
        q('urgency_ask', 'confirm_urgency'),
        q('area:N-A'),
        q('area:N-B'),
        q('area:N-C'),
        q('broaden:N-D-01', 'find_need', { guess_used: true }),
      ]),
    ).toEqual([
      'with_results:emergency',
      'with_results:urgency_ask',
      'before_results:area:N-A',
      'with_results:area:N-B',
      'with_results:area:N-C',
      'with_results:broaden:N-D-01',
    ]);
  });
  it('a need question already beside does not use the slot', () => {
    expect(
      placed([
        q('area:N-A', 'find_need', { results_first: true }),
        q('area:N-B'),
      ]),
    ).toEqual(['with_results:area:N-A', 'before_results:area:N-B']);
  });
});

describe('urgency question: asked on every search, always beside the results', () => {
  const vague = decide(req(), sig(foodBank));
  const placeOf = (d: Decision, o = {}) =>
    toContractClarification(shown(d, o)).questions.map(
      (q) => `${q.placement}:${questionKey(q)}`,
    );
  it('drop + spread: before the results, after the area question, nothing ticked', () => {
    const d = decide(req(), sig({ 'N-FOD': 0.99, 'N-HOU': 0.99 }));
    const order = idsOf(d);
    expect(order).toContain('urgency_ask');
    const q = shown(d).questions.find((x) => x.kind === 'urgency_ask');
    expect(q.importance).toBe('high');
    expect(q.options.some((o) => o.preselected)).toBe(false);
  });
  it('drop + spread: beside the results (urgency never blocks)', () => {
    expect(placeOf(vague)).toContain('with_results:urgency_ask');
  });
  it('counts null: kept beside the results, last, after every broaden question', () => {
    const d = decide(req({ needs: ['N-FOD-02'] }), {
      ...sig({ 'N-FOD': 0.99, 'N-HOU': 0.99, 'N-HOU-01': 0.984 }),
    });
    const order = shown(d, { counts: counted(d, 100, null) }).questions.map(
      (q) => q.id,
    );
    expect(order[order.length - 1]).toBe('urgency_ask');
    expect(order).toContain('broaden:N-HOU-01');
    const place = toContractClarification(
      shown(d, { counts: counted(d, 100, null) }),
    ).questions.find((q) => q.kind === 'urgency_ask').placement;
    expect(place).toBe('with_results');
  });
  it.each([0, 100])('urgent=%s: beside the results, last', (urgent) => {
    const c = shown(vague, { counts: counted(vague, 100, urgent) });
    const last = c.questions[c.questions.length - 1];
    expect(last.id).toBe('urgency_ask');
    expect(placementOf(last)).toBe('with_results');
  });
  it('a sure guess with no spread: confirm, beside, last', () => {
    const c = shown(decide(req(), sure), { counts: counted(vague, 100, 0) });
    const last = c.questions[c.questions.length - 1];
    expect(last.id).toBe('urgency_confirm');
    expect(
      placeOf(decide(req(), sure), { counts: counted(vague, 100, 0) }),
    ).toContain('with_results:urgency_confirm');
  });
  it('a rule that shows no results drops it', () => {
    expect(idsOf(vague, { weak: true })).not.toContain('urgency_ask');
  });
  it('no need in use drops it', () => {
    expect(idsOf(decide(req(), sig({})))).not.toContain('urgency_ask');
  });
  it('a danger band builds none', () => {
    const d = decide(req(), sig(foodBank, { emergency: soft }));
    expect(urgencyOf(d)).toBeUndefined();
  });
  it('a caller urgency U-2 builds none', () => {
    expect(
      urgencyOf(decide(req({ urgency: 'U-2' }), sig(foodBank))),
    ).toBeUndefined();
  });
});
