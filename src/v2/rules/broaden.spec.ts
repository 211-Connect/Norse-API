import { placementOf, toContractClarification } from './contract';
import { decide, finalize } from './engine';
import { localizeClarification } from './localize';
import { Decision } from './types';
import { req, sig } from '../../common/testing/v2-rules-helpers';

const soft = { status: 'ok' as const, score: 0.3, floor_hit: false };
const popup = { status: 'ok' as const, score: 0.9, floor_hit: false };
const byId = (d: Decision, id: string) => d.candidates.find((q) => q.id === id);
const values = (q: { options: { value: string | null }[] } | undefined) =>
  q?.options.map((o) => o.value) ?? [];
const counts = (by_code: Record<string, number> | null, total = 100) => ({
  total,
  by_code,
});
const allCounted = (d: Decision, n = 5) =>
  Object.fromEntries(d.count_codes.map((c) => [c, n]));

describe('broaden questions (candidates)', () => {
  const d = decide(req(), sig({ 'N-FOD': 0.99, 'N-FOD-02': 1 }));
  it('kind 1 offers the guessed need and the other needs of its area', () => {
    const q = byId(d, 'broaden:N-FOD-02');
    expect(q.type).toBe('find_need');
    expect(q.reason).toBe('broaden_same');
    expect(values(q)).toEqual(
      expect.arrayContaining([
        'N-FOD-02',
        'N-FOD-01',
        'N-FOD-03',
        'N-FOD-04',
        'N-FOD-05',
        'N-FOD-06',
      ]),
    );
    expect(values(q).every((v) => v.startsWith('N-FOD-'))).toBe(true);
  });
  it('kind 2 offers the related needs of another area', () => {
    const q = byId(d, 'related:N-FOD-02');
    expect(q.reason).toBe('broaden_related');
    expect(values(q).sort()).toEqual(['N-HLT-02', 'N-MON-03']);
  });
  it('the guessed need is a pre-selected option of kind 1 only', () => {
    const q = byId(d, 'broaden:N-FOD-02');
    expect(q.options.filter((o) => o.preselected).map((o) => o.value)).toEqual([
      'N-FOD-02',
    ]);
    expect(byId(d, 'related:N-FOD-02').options.some((o) => o.preselected)).toBe(
      false,
    );
  });
  it('a caller pick is not offered again; its area still offers the others', () => {
    const c = decide(req({ needs: ['N-FOD-02'] }), sig({}));
    const q = byId(c, 'broaden:N-FOD-02');
    expect(values(q)).not.toContain('N-FOD-02');
    expect(values(q)).toContain('N-FOD-01');
    expect(q.options.some((o) => o.preselected)).toBe(false);
  });
  it('passed needs are never offered; an answered kind 1 leaves kind 2', () => {
    const siblings = [
      'N-FOD-01',
      'N-FOD-03',
      'N-FOD-04',
      'N-FOD-05',
      'N-FOD-06',
    ];
    const c = decide(
      req({ needs: ['N-FOD-02'], passed_needs: siblings }),
      sig({}),
    );
    expect(byId(c, 'broaden:N-FOD-02')).toBeUndefined();
    expect(values(byId(c, 'related:N-FOD-02'))).toEqual([
      'N-MON-03',
      'N-HLT-02',
    ]);
  });
  it('no broaden question when no need is clear, or when the kind is only likely', () => {
    expect(decide(req(), sig({})).candidates.map((q) => q.id)).not.toContain(
      'broaden:N-FOD-02',
    );
    const likely = decide(req(), sig({ 'N-FOD': 0.9, 'N-FOD-01': 0.96 }));
    expect(likely.candidates.some((q) => q.id.startsWith('broaden:'))).toBe(
      false,
    );
    const area = decide(req(), sig({ 'N-FOD': 0.85 }));
    expect(
      area.candidates.some(
        (q) => q.id.startsWith('broaden:') || q.id.startsWith('related:'),
      ),
    ).toBe(false);
  });
  it('clarify never drops it', () => {
    const c = decide(req({ clarify: 'never' }), sig({ 'N-FOD-02': 1 }));
    expect(c.candidates.some((q) => q.id.startsWith('broaden:'))).toBe(false);
  });
  it('the count codes cover the broaden options', () => {
    expect(d.count_codes).toEqual(
      expect.arrayContaining(['N-FOD-01', 'N-MON-03', 'N-HLT-02']),
    );
  });
});

describe('broaden questions (finalize)', () => {
  const d = decide(req(), sig({ 'N-FOD': 0.99, 'N-FOD-02': 1 }));
  const run = (by: Record<string, number> | null, o = {}) =>
    finalize(d, { counts: counts(by), match: 'spread', ...o });

  it('kind 1 shows first, kind 2 after the answer; one at a time', () => {
    const r = run(allCounted(d));
    const ids = r.questions.map((q) => q.id);
    expect(ids[0]).toBe('broaden:N-FOD-02');
    expect(ids).toContain('related:N-FOD-02');
    expect(ids.indexOf('broaden:N-FOD-02')).toBeLessThan(
      ids.indexOf('related:N-FOD-02'),
    );
  });
  it('drops a 0-count offer but keeps the pre-selected guess', () => {
    const by = { ...allCounted(d), 'N-FOD-02': 0, 'N-FOD-01': 0 };
    const q = run(by).questions.find((x) => x.id === 'broaden:N-FOD-02');
    expect(values(q)).toContain('N-FOD-02');
    expect(values(q)).not.toContain('N-FOD-01');
  });
  it('drops the question when fewer than 2 options have services', () => {
    const by = Object.fromEntries(d.count_codes.map((c) => [c, 0]));
    by['N-MON-03'] = 3;
    const r = run(by);
    expect(r.questions.map((q) => q.id)).not.toContain('related:N-FOD-02');
  });
  it('drops both when the counts failed (null is never zero)', () => {
    const r = run(null);
    expect(r.questions.some((q) => /^(broaden|related):/.test(q.id))).toBe(
      false,
    );
  });
  it('kind clear pre-selects the guess; a name-match answer does not offer it', () => {
    const clear = run(allCounted(d)).questions.find((q) =>
      q.id.startsWith('broaden:'),
    );
    expect(clear.options.find((o) => o.value === 'N-FOD-02').preselected).toBe(
      true,
    );
    const named = run(allCounted(d), { match: 'concentrated' }).questions.find(
      (q) => q.id.startsWith('broaden:'),
    );
    expect(values(named)).not.toContain('N-FOD-02');
    expect(named.options.some((o) => o.preselected)).toBe(false);
  });
  it('a likely kind, an open area and no results keep no broaden question', () => {
    const likely = decide(req(), sig({ 'N-FOD': 0.9, 'N-FOD-01': 0.96 }));
    const r = finalize(likely, {
      counts: counts(allCounted(likely)),
      match: 'spread',
    });
    expect(r.questions.some((q) => /^(broaden|related):/.test(q.id))).toBe(
      false,
    );
    const none = finalize(d, { counts: counts(allCounted(d), 0) });
    expect(none.questions.some((q) => /^(broaden|related):/.test(q.id))).toBe(
      false,
    );
  });
  it('the soft emergency question stays first; the question sits beside the results', () => {
    const s = decide(req(), sig({ 'N-FOD-02': 1 }, { emergency: soft }));
    const r = finalize(s, { counts: counts(allCounted(s)), match: 'spread' });
    expect(r.questions[0].id).toBe('emergency');
    const q = r.questions.find((x) => x.id === 'broaden:N-FOD-02');
    expect(placementOf(q)).toBe('with_results');
  });
  it('a popup search keeps the question (it shows after the card closes)', () => {
    const s = decide(req(), sig({ 'N-FOD-02': 1 }, { emergency: popup }));
    const r = finalize(s, { counts: counts(allCounted(s)), match: 'spread' });
    expect(r.questions.map((q) => q.id)).toEqual(
      expect.arrayContaining(['emergency', 'broaden:N-FOD-02']),
    );
  });
  it('the contract carries preselected and nothing else new', () => {
    const c = toContractClarification(run(allCounted(d)));
    const o = c.questions[0].options.find((x) => x.value === 'N-FOD-02');
    expect(o.preselected).toBe(true);
    const other = c.questions[0].options.find((x) => x.value === 'N-FOD-01');
    expect('preselected' in other).toBe(false);
  });
  it('the cap of 3 questions holds', () => {
    expect(run(allCounted(d)).questions.length).toBeLessThanOrEqual(3);
  });
});

describe('broaden questions in Spanish', () => {
  it('translate the stems and keep the area name', () => {
    const d = decide(req(), sig({ 'N-FOD-02': 1 }));
    const r = finalize(d, {
      counts: { total: 100, by_code: allCounted(d) },
      match: 'spread',
    });
    const es = localizeClarification(r, 'es');
    expect(es.questions[0].stem).toBe(
      '¿Busca Comida y agua? Agregue lo que le sirva:',
    );
    expect(es.questions[1].stem).toBe(
      '¿También necesita ayuda con alguno de estos?',
    );
  });
});

describe('broaden crisis-first order and sleep-tonight urgency', () => {
  const d = decide(req(), sig({ 'N-HOU': 0.99, 'N-HOU-01': 1 }));
  const rel = (by: Record<string, number>) =>
    finalize(d, { counts: counts(by), match: 'spread' }).questions.find(
      (q) => q.id === 'related:N-HOU-01',
    );
  it('puts Safety before the other options whatever the counts', () => {
    const by = {
      ...allCounted(d, 1),
      'N-FOD-04': 90,
      'N-HLT-01': 50,
      'N-SAF-01': 2,
    };
    expect(values(rel(by))[0]).toBe('N-SAF-01');
    expect(values(rel(by))).toEqual(['N-SAF-01', 'N-FOD-04', 'N-HLT-01']);
  });
  it('the sleep-tonight option carries urgency U-1; others carry none', () => {
    const e = decide(req(), sig({ 'N-HOU': 0.99, 'N-HOU-02': 1 }));
    const q = finalize(e, {
      counts: counts(allCounted(e)),
      match: 'spread',
    }).questions.find((x) => x.id === 'broaden:N-HOU-02');
    const sleep = q.options.find((o) => o.value === 'N-HOU-01');
    expect(sleep.urgency).toBe('U-1');
    expect(q.options.filter((o) => o.urgency).length).toBe(1);
    const contract = toContractClarification(
      finalize(e, { counts: counts(allCounted(e)), match: 'spread' }),
    );
    expect(JSON.stringify(contract)).toContain('"urgency":"U-1"');
  });
});
