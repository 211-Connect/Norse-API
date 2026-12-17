import { toContractClarification } from './contract';
import { STEMS } from './config';
import { decide, finalize } from './engine';
import { localizeClarification } from './localize';
import { childrenOf, TIER1_CODES } from './sune';
import { Decision } from './types';
import { req, sig } from '../../common/testing/v2-rules-helpers';

const soft = { status: 'ok' as const, score: 0.3, floor_hit: false };
const byId = (d: Decision, id: string) => d.candidates.find((q) => q.id === id);
const values = (q: { options: { value: string | null }[] } | undefined) =>
  q?.options.map((o) => o.value) ?? [];
const ticked = (q: {
  options: { value: string | null; preselected?: boolean }[];
}) => q.options.filter((o) => o.preselected).map((o) => o.value);
const counts = (by_code: Record<string, number> | null, total = 100) => ({
  total,
  by_code,
});
const allCounted = (d: Decision, n = 5) =>
  Object.fromEntries(d.count_codes.map((c) => [c, n]));
const areasQ = (d: Decision) =>
  d.candidates.find((q) => q.reason === 'broaden_areas');
const ids = (d: Decision) =>
  d.candidates.map((q) => q.id).filter((id) => !id.startsWith('urgency_'));
const shown = (d: Decision, o = {}) =>
  finalize(d, { counts: counts(allCounted(d)), match: 'spread', ...o });

const foodBank = sig({ 'N-FOD': 0.99, 'N-FOD-02': 1 });
const foodAndShelter = sig({ 'N-FOD': 0.99, 'N-HOU': 0.99, 'N-HOU-01': 0.984 });

describe('tier-2 broaden: a guessed area offers every kind of the area', () => {
  const d = decide(req(), foodBank);
  it('lists every kind of the area, the guess ticked', () => {
    const q = byId(d, 'broaden:N-FOD-02');
    expect(q.reason).toBe('broaden_same');
    expect(values(q).sort()).toEqual([...childrenOf('N-FOD')].sort());
    expect(ticked(q)).toEqual(['N-FOD-02']);
  });
  it('builds no tier-1 broaden while an area is only guessed, and no related question', () => {
    expect(ids(d)).toEqual(['broaden:N-FOD-02']);
  });
  it('keeps a 0-count kind and the same list as narrow', () => {
    const by = { ...allCounted(d), 'N-FOD-01': 0, 'N-FOD-03': 0 };
    const q = shown(d, { counts: counts(by) }).questions[0];
    expect(values(q)).toContain('N-FOD-01');
    expect(values(q)).toContain('N-FOD-03');
    expect(values(q)).toHaveLength(childrenOf('N-FOD').length);
  });
  it('a name match keeps the guess ticked too', () => {
    const q = shown(d, { match: 'concentrated' }).questions[0];
    expect(ticked(q)).toEqual(['N-FOD-02']);
  });
  it('a caller pick in the area ends the tier-2 question', () => {
    const c = decide(req({ needs: ['N-FOD-02'] }), foodBank);
    expect(ids(c).some((i) => byId(c, i).reason === 'broaden_same')).toBe(
      false,
    );
  });
  it('a passed kind is not offered', () => {
    const c = decide(req({ passed_needs: ['N-FOD-05'] }), foodBank);
    expect(values(byId(c, 'broaden:N-FOD-02'))).not.toContain('N-FOD-05');
  });
  it('is dropped when the counts failed (null is never zero)', () => {
    expect(
      finalize(d, { counts: counts(null), match: 'spread' }).questions.filter(
        (q) => q.type !== 'confirm_urgency',
      ),
    ).toEqual([]);
  });
  it('no question when no need is clear, or when the kind is only likely', () => {
    expect(ids(decide(req(), sig({})))).not.toContain('broaden:N-FOD');
    expect(
      decide(req(), sig({})).candidates.some((q) =>
        q.id.startsWith('broaden:'),
      ),
    ).toBe(false);
    expect(
      ids(decide(req(), sig({ 'N-FOD': 0.9, 'N-FOD-01': 0.96 }))).some((i) =>
        i.startsWith('broaden:'),
      ),
    ).toBe(false);
  });
  it('clarify never drops it', () => {
    expect(ids(decide(req({ clarify: 'never' }), foodBank))).toEqual([]);
  });
});

describe('tier-1 broaden: every area settled, the areas in use ticked', () => {
  const picked = decide(req({ needs: ['N-FOD-02'] }), sig({}));
  it("lists every tier 1 need and ticks the person's area", () => {
    const q = byId(picked, 'broaden:N-FOD');
    expect(q.reason).toBe('broaden_areas');
    expect(values(q).sort()).toEqual([...TIER1_CODES].sort());
    expect(ticked(q)).toEqual(['N-FOD']);
  });
  it('a tier 1 pick ends it (the list was seen); a new area gets the narrow question', () => {
    const c = decide(req({ needs: ['N-FOD-02', 'N-FOD', 'N-HOU'] }), sig({}));
    expect(ids(c)).toEqual(['area:N-HOU']);
  });
  it('housing: narrow first, then the tier-1 broaden after the kind is picked', () => {
    const open = decide(req(), sig({ 'N-HOU': 0.99 }));
    expect(ids(open)).toEqual(['area:N-HOU']);
    const done = decide(req({ needs: ['N-HOU-01'] }), sig({ 'N-HOU': 0.99 }));
    expect(ids(done)).toEqual(['broaden:N-HOU']);
  });
  it('help: the start question picks a tier 1 need, narrow follows, no broaden', () => {
    const c = decide(req({ needs: ['N-FOD', 'N-FOD-01'] }), sig({}));
    expect(ids(c)).toEqual([]);
  });
  it('two picked kinds in two areas tick both areas', () => {
    const c = decide(req({ needs: ['N-FOD-02', 'N-HOU-01'] }), sig({}));
    expect(ticked(areasQ(c)).sort()).toEqual(['N-FOD', 'N-HOU']);
  });
  it('is not offered when the counts failed', () => {
    expect(
      finalize(picked, {
        counts: counts(null),
        match: 'spread',
      }).questions.filter((q) => q.type !== 'confirm_urgency'),
    ).toEqual([]);
  });
});

describe('two needs: narrow each before any broaden', () => {
  const d = decide(req(), foodAndShelter);
  it('narrow Food first, then the guessed Housing, with Sleep Tonight ticked', () => {
    expect(ids(d)).toEqual(
      expect.arrayContaining(['area:N-FOD', 'broaden:N-HOU-01']),
    );
    const r = shown(d);
    expect(r.questions.map((q) => q.id)).toEqual([
      'area:N-FOD',
      'broaden:N-HOU-01',
      'urgency_ask',
    ]);
    const housing = r.questions[1];
    expect(values(housing).sort()).toEqual([...childrenOf('N-HOU')].sort());
    expect(ticked(housing)).toEqual(['N-HOU-01']);
  });
  it('one area per question: no mixed list', () => {
    for (const q of shown(d).questions.filter(
      (x) => x.type !== 'confirm_urgency',
    )) {
      const areas = new Set(q.options.map((o) => o.value.slice(0, 5)));
      expect(areas.size).toBe(1);
    }
  });
  it('after a Food pick the Housing guess still asks; the tier-1 list waits', () => {
    const c = decide(req({ needs: ['N-FOD-04'] }), foodAndShelter);
    expect(ids(c)).toEqual(['broaden:N-HOU-01']);
  });
  it('after both picks the tier-1 broaden shows with both areas ticked', () => {
    const c = decide(req({ needs: ['N-FOD-04', 'N-HOU-01'] }), foodAndShelter);
    expect(ids(c)).toEqual([areasQ(c).id]);
    expect(ticked(areasQ(c)).sort()).toEqual(['N-FOD', 'N-HOU']);
  });
});

describe('question order and the cap', () => {
  it('narrow, then tier-2 broaden, then tier-1 broaden; at most 3', () => {
    const d = decide(req(), foodAndShelter);
    expect(shown(d).questions.length).toBeLessThanOrEqual(3);
    const e = decide(req(), sig({ 'N-FOD-02': 1 }, { emergency: soft }));
    expect(shown(e).questions[0].id).toBe('emergency');
  });
});

describe('stems', () => {
  const words = (s: string) => s.replace('{area}', 'Area').split(/\s+/).length;
  it('every need question stem has at most 6 words', () => {
    for (const k of [
      'area',
      'broaden',
      'broadenAreas',
      'start',
      'noMatch',
    ] as const) {
      expect(words(STEMS[k])).toBeLessThanOrEqual(6);
    }
  });
  it('narrow and broaden differ', () => {
    expect(STEMS.area).not.toBe(STEMS.broaden);
    expect(STEMS.broaden).not.toBe(STEMS.broadenAreas);
  });
  it('Spanish stems are as short and keep the area name', () => {
    const d = decide(req(), foodBank);
    const es = localizeClarification(shown(d), 'es');
    expect(es.questions[0].stem).toBe('¿Necesita más ayuda con Comida y agua?');
    const t1 = decide(req({ needs: ['N-FOD-02'] }), sig({}));
    const es1 = localizeClarification(shown(t1), 'es');
    expect(es1.questions[0].stem).toBe('¿Necesita ayuda con algo más?');
    for (const q of [...es.questions, ...es1.questions]) {
      expect(
        q.stem.replace('Comida y agua', 'X').split(/\s+/).length,
      ).toBeLessThanOrEqual(6);
    }
  });
});

describe('crisis-first order only on crisis searches', () => {
  const by = (d: Decision) => ({
    ...allCounted(d, 1),
    'N-FOD': 90,
    'N-HLT': 50,
    'N-SAF': 2,
    'N-MHS': 1,
  });
  it('no crisis: order follows score and counts', () => {
    const d = decide(req({ needs: ['N-HOU-01'] }), sig({}));
    const q = shown(d, { counts: counts(by(d)) }).questions[0];
    expect(values(q)[0]).toBe('N-FOD');
  });
  it('soft crisis: Mental Health, then Safety, then the rest', () => {
    const d = decide(
      req({ needs: ['N-HOU-01'] }),
      sig({}, { emergency: soft }),
    );
    const q = shown(d, { counts: counts(by(d)) }).questions.find((x) =>
      x.id.startsWith('broaden:'),
    );
    expect(values(q).slice(0, 3)).toEqual(['N-MHS', 'N-SAF', 'N-FOD']);
  });
});

describe('broaden questions stay out of R4, R5 and no_results', () => {
  const d = decide(req(), foodBank);
  const unclear: Decision = { ...d, need_level: 'unclear' };
  const broadenIds = (c: { questions: { id: string }[] }) =>
    c.questions.map((q) => q.id).filter((i) => i.startsWith('broaden:'));
  it('R4 (spread, no clear need) drops them', () => {
    expect(broadenIds(shown(unclear, { match: 'spread' }))).toEqual([]);
  });
  it('R5 (no match, no clear need) drops them', () => {
    expect(broadenIds(shown(unclear, { match: 'none' }))).toEqual([]);
  });
  it('no_results drops them', () => {
    expect(broadenIds(shown(d, { counts: counts(allCounted(d), 0) }))).toEqual(
      [],
    );
  });
  it('R2 keeps them (control)', () => {
    expect(broadenIds(shown(d))).toEqual(['broaden:N-FOD-02']);
  });
});

describe('sleep-tonight urgency and the contract', () => {
  const e = decide(req(), sig({ 'N-HOU': 0.99, 'N-HOU-02': 1 }));
  it('the sleep-tonight option carries urgency U-1; others carry none', () => {
    const q = shown(e).questions.find((x) => x.id === 'broaden:N-HOU-02');
    expect(q.options.find((o) => o.value === 'N-HOU-01').urgency).toBe('U-1');
    expect(q.options.filter((o) => o.urgency).length).toBe(1);
    expect(JSON.stringify(toContractClarification(shown(e)))).toContain(
      '"urgency":"U-1"',
    );
  });
  it('the narrow housing question carries urgency U-1 on sleep-tonight too', () => {
    const a = decide(req(), sig({ 'N-HOU': 0.99 }));
    const q = byId(a, 'area:N-HOU');
    expect(q.options.find((o) => o.value === 'N-HOU-01').urgency).toBe('U-1');
    expect(q.options.filter((o) => o.urgency).length).toBe(1);
  });
  it('the contract carries preselected on ticked options only', () => {
    const c = toContractClarification(shown(e));
    const o = c.questions[0].options;
    expect(o.find((x) => x.value === 'N-HOU-02').preselected).toBe(true);
    expect('preselected' in o.find((x) => x.value === 'N-HOU-03')).toBe(false);
  });
});

describe('urgency sits before the broadening questions', () => {
  const urgent = {
    urgency: { level: 'U-2' as const, score: 0.95 },
  };
  it('beside the results the urgency question comes before broaden_same and broaden_areas', () => {
    const d = decide(req(), sig({ 'N-FOD': 0.99, 'N-FOD-02': 1 }, urgent));
    const reasons = shown(d, {
      counts: { ...counts(allCounted(d)), urgent: 10 },
    }).questions.map((q) => d.candidates.find((c) => c.id === q.id)?.reason);
    const u = reasons.indexOf('urgency_inferred');
    expect(u).toBeGreaterThanOrEqual(0);
    for (const r of ['broaden_same', 'broaden_areas']) {
      const i = reasons.indexOf(r as never);
      if (i >= 0) expect(u).toBeLessThan(i);
    }
  });
});
