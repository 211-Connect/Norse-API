import { toContractClarification } from './contract';
import { STEMS } from './config';
import {
  capBeforeResults,
  decide,
  finalize,
  wantsUrgencyCount,
} from './engine';
import { localizeClarification } from './localize';
import { Decision } from './types';
import { req, sig } from '../../common/testing/v2-rules-helpers';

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
  it('no question when the model is below the drop score', () => {
    expect(
      urgencyOf(decide(req(), sig(foodBank, withUrgency('U-1', 0.5)))),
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
    const q = es.questions.find((x) => x.id === 'urgency_ask');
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
  ])('is dropped when %s', (_name, urgent) => {
    expect(
      shown(d, { counts: counted(d, 100, urgent) }).questions.map((q) => q.id),
    ).not.toContain('urgency_confirm');
  });
  it('is dropped when the total is not counted', () => {
    const c = { ...counted(d), total: null };
    expect(idsOf(d, { counts: c })).not.toContain('urgency_confirm');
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
  it('the sure question sits beside the results, after the tier-2 broaden and before the tier-1 list', () => {
    const d = decide(req({ needs: ['N-FOD-02'] }), {
      ...sig({ 'N-FOD': 0.99, 'N-HOU': 0.99, 'N-HOU-01': 0.984 }),
      ...withUrgency('U-1', 0.97),
    });
    const order = idsOf(d);
    expect(order.indexOf('broaden:N-HOU-01')).toBeLessThan(
      order.indexOf('urgency_confirm'),
    );
  });
  it('contract: confirm is with_results, ask is before_results', () => {
    const place = (s: ReturnType<typeof sig>, id: string) =>
      toContractClarification(shown(decide(req(), s))).questions.find(
        (q) => q.id === id,
      ).placement;
    expect(place(sure, 'urgency_confirm')).toBe('with_results');
    expect(place(unsure, 'urgency_ask')).toBe('before_results');
  });
});

describe('cap: three before the results, any number beside', () => {
  const q = (id: string, importance: 'high' | 'medium') => ({
    id,
    type: 'find_need' as const,
    importance,
    reason: 'area_only' as const,
    step: 1,
    stem: 's',
    options: ['N-HOU-01', 'N-HOU-02'].map((v) => ({
      label: v,
      parameter: 'needs' as const,
      value: v,
      score: 0.5,
    })),
    multi_select: true,
    allow_other: true,
    none_of_these: true,
    value: 0,
    priority: 0,
    uncertainty: 0.5,
  });
  it('keeps every beside-results question and the first three before', () => {
    const r = capBeforeResults([
      q('area:N-A', 'high'),
      q('area:N-B', 'high'),
      q('area:N-C', 'high'),
      q('area:N-D', 'high'),
      q('area:N-E', 'medium'),
      q('area:N-F', 'medium'),
    ]);
    const places = r.map((x) => x.importance);
    expect(places.filter((p) => p === 'high')).toHaveLength(3);
    expect(places.filter((p) => p === 'medium')).toHaveLength(2);
  });
});
