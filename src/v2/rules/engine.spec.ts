/* eslint-disable @typescript-eslint/no-require-imports */
import { placementOf } from './contract';
import { decide, finalize } from './engine';
import { LABELS, RULES_VERSION } from './config';
import { BAND_BASE } from './importance';
import { needText } from './need-text';
import { isTier1, isTier2, NX, tier1Of } from './sune';
import { req, sig } from '../../common/testing/v2-rules-helpers';
import { Decision, Question } from './types';
import { asksNeeds } from './questions';

const golden: {
  rows: {
    query: string;
    needs: Record<string, number>;
    emergency: { score: number; floor_hit: boolean };
  }[];
} = require('./__fixtures__/golden-scores.json');

const mk = (
  id: string,
  step: number,
  values: string[],
  parameter: 'needs' | 'urgency' = 'needs',
  uncertainty = 0.5,
) => ({
  id,
  kind: id.split(':')[0] as Question['kind'],
  about: id.split(':')[1] ?? null,
  type:
    parameter === 'needs'
      ? ('find_need' as const)
      : id === 'emergency'
        ? ('emergency' as const)
        : ('confirm_urgency' as const),
  importance: 'high' as const,
  reason: 'no_need' as const,
  step,
  stem: 's',
  options: values.map((v) => ({
    label: v,
    parameter,
    value: v,
    ...(parameter === 'needs' ? { score: 0 } : {}),
  })),
  multi_select: true,
  allow_other: true,
  none_of_these: true,
  value: 0,
  priority: 0,
  uncertainty,
});
const dec = (
  candidates: ReturnType<typeof mk>[],
  option_scores: Record<string, number> = {},
  need_level: Decision['need_level'] = 'unclear',
): Decision => ({
  rules_version: RULES_VERSION,
  option_scores,
  emergency_band: 'none',
  cacheable: true,
  needs: [],
  boost_needs: [],
  nx: false,
  urgency: { value: 'U-X', source: 'default', state: 'drop' },
  need_level,
  open_areas: [],
  likely_areas: [],
  candidates,
  count_codes: [],
});

const withNeed = (d: Decision): Decision => ({
  ...d,
  needs: [{ code: 'N-HOU', state: 'use', source: 'caller' }],
});

describe('finalize', () => {
  const counts = (total: number, by_code: Record<string, number> | null) => ({
    total,
    by_code,
    urgent: 1,
  });
  it('match concentrated keeps emergency + time, and need questions quiet', () => {
    const d = dec([
      mk('emergency', 0, ['U-3'], 'urgency'),
      mk('urgency_ask', 1, ['U-1'], 'urgency'),
      mk('start', 2, ['N-HOU', 'N-FOD']),
    ]);
    const r = finalize(d, {
      counts: counts(10, { 'N-HOU': 5 }),
      match: 'concentrated',
    });
    expect(r.questions.map((q) => q.id)).toEqual(['emergency', 'start']);
    expect(placementOf(r.questions.find((q) => q.id === 'start')!)).toBe(
      'with_results',
    );
  });
  it('match concentrated with a picked need keeps emergency + time, and need questions quiet', () => {
    const d = withNeed(
      dec([
        mk('emergency', 0, ['U-3'], 'urgency'),
        mk('urgency_ask', 1, ['U-1'], 'urgency'),
        mk('start', 2, ['N-HOU', 'N-FOD']),
      ]),
    );
    const r = finalize(d, {
      counts: counts(10, { 'N-HOU': 5 }),
      match: 'concentrated',
    });
    expect(r.questions.map((q) => q.id)).toEqual([
      'emergency',
      'urgency_ask',
      'start',
    ]);
    expect(placementOf(r.questions.find((q) => q.id === 'start')!)).toBe(
      'with_results',
    );
  });
  it('sets counts and keeps 0-count options; a code missing from counted by_code is 0', () => {
    // An Elasticsearch aggregation can leave out a code with no matches, so a
    // missing key in a counted by_code means 0 results, not "unknown".
    const d = dec([mk('start', 2, ['N-HOU', 'N-FOD', 'N-MON'])]);
    const r = finalize(d, {
      counts: counts(10, { 'N-HOU': 4, 'N-FOD': 0 }),
    });
    expect(
      r.questions[0].options.map((o) => [o.value, o.results_count, o.score]),
    ).toEqual([
      ['N-HOU', 4, 0.3],
      ['N-FOD', 0, 0],
      ['N-MON', 0, 0],
    ]);
  });
  it('an option the server did not count carries results_count null (Lucas 2026-11-13, question 7)', () => {
    const d = dec([
      mk('emergency', 0, ['U-3'], 'urgency'),
      mk('start', 2, ['N-HOU', 'N-FOD']),
    ]);
    const r = finalize(d, {
      counts: counts(10, null),
    });
    expect(r.questions.map((q) => q.id)).toEqual(['emergency', 'start']);
    for (const q of r.questions) {
      for (const o of q.options) expect(o.results_count).toBeNull();
    }
  });
  it('a counted option keeps its number; no question carries level', () => {
    const d = dec([mk('start', 2, ['N-HOU', 'N-FOD'])]);
    for (const o of d.candidates[0].options) o.score = 0.4;
    const [q] = finalize(d, {
      counts: counts(10, { 'N-HOU': 4, 'N-FOD': 6 }),
    }).questions;
    expect(q.options.map((o) => o.results_count)).toEqual([6, 4]); // sorted by score: the larger count first
    expect(q).not.toHaveProperty('level');
  });
  it('options with no model score keep build order; a 0 count goes last', () => {
    const d = dec([mk('start', 2, ['N-HOU', 'N-FOD', 'N-MON', 'N-HLT'])]);
    const [q] = finalize(d, {
      counts: counts(10, { 'N-HOU': 0, 'N-FOD': 2, 'N-MON': 1, 'N-HLT': 9 }),
    }).questions;
    expect(q.options.map((o) => o.value)).toEqual([
      'N-FOD',
      'N-MON',
      'N-HLT',
      'N-HOU',
    ]);
  });
  it('start question the model cannot rank (small real scores) keeps the default area order whatever the counts', () => {
    const d = decide(req(), sig({ 'N-FOD': 0.01, 'N-LEG': 0.29 }));
    const [q] = finalize(d, {
      counts: counts(100, { 'N-LEG': 90, 'N-HOU': 1, 'N-FOD': 1, 'N-MON': 1 }),
    }).questions.filter((x) => x.id === 'start');
    const values = q.options.map((o) => o.value);
    expect(values.slice(0, 3)).toEqual(['N-HOU', 'N-FOD', 'N-MON']);
  });
  it('a soft emergency band with a small Mental Health score leads with the crisis areas, then the default area order', () => {
    const d = decide(
      req(),
      sig(
        { 'N-FOD': 0.01, 'N-LEG': 0.29, 'N-MHS-01': 0.2 },
        { emergency: { status: 'ok', score: 0.3, floor_hit: false } },
      ),
    );
    const [q] = finalize(d, {
      counts: counts(100, {
        'N-LEG': 90,
        'N-MHS-01': 80,
        'N-HOU': 1,
        'N-FOD': 1,
        'N-MON': 1,
      }),
    }).questions.filter((x) => x.id === 'start');
    const values = q.options.map((o) => o.value);
    expect(values.slice(0, 5)).toEqual([
      'N-MHS',
      'N-SAF',
      'N-HOU',
      'N-FOD',
      'N-MON',
    ]);
  });
  it('an area question the model cannot rank stays sorted by result count', () => {
    const d = dec([mk('area:N-HOU', 2, ['N-HOU-01', 'N-HOU-02', 'N-HOU-03'])]);
    const [q] = finalize(d, {
      counts: counts(100, { 'N-HOU-01': 0, 'N-HOU-02': 1, 'N-HOU-03': 50 }),
    }).questions;
    expect(q.options.map((o) => o.value)).toEqual([
      'N-HOU-03',
      'N-HOU-02',
      'N-HOU-01',
    ]);
  });
  it('keeps the decide-time uncertainty when an option has 0 results', () => {
    const d = dec([mk('start', 2, ['N-HOU', 'N-FOD', 'N-MON'], 'needs', 0.8)], {
      'N-HOU': 0.4,
      'N-FOD': 0.4,
      'N-MON': 0.05,
    });
    const [q] = finalize(d, {
      counts: counts(10, { 'N-HOU': 5, 'N-FOD': 0, 'N-MON': 5 }),
    }).questions;
    expect(q.options.map((o) => o.value)).toEqual(['N-HOU', 'N-MON', 'N-FOD']);
    expect(q.uncertainty).toBe(0.8);
  });
  it('keeps the decide-time uncertainty when no option was dropped', () => {
    const d = dec([mk('start', 2, ['N-HOU', 'N-FOD'], 'needs', 0.42)]);
    const [q] = finalize(d, {
      counts: counts(10, { 'N-HOU': 5, 'N-FOD': 5 }),
    }).questions;
    expect(q.uncertainty).toBe(0.42);
  });
  it('by_code null (not counted) keeps every option, results_count null', () => {
    const d = dec([mk('start', 2, ['N-HOU', 'N-FOD'])]);
    const r = finalize(d, {
      counts: counts(10, null),
    });
    expect(r.questions[0].options).toEqual([
      {
        label: 'N-HOU',
        parameter: 'needs',
        value: 'N-HOU',
        results_count: null,
        score: 0,
      },
      {
        label: 'N-FOD',
        parameter: 'needs',
        value: 'N-FOD',
        results_count: null,
        score: 0,
      },
    ]);
  });
  it('an empty counted by_code keeps every need option with count 0; null keeps them uncounted', () => {
    const d = dec([mk('start', 2, ['N-HOU', 'N-FOD'])]);
    const [q] = finalize(d, {
      counts: counts(10, {}),
    }).questions;
    expect(q.options.map((o) => o.results_count)).toEqual([0, 0]);
    expect(finalize(d, { counts: counts(10, null) }).questions).toHaveLength(1);
  });
  it('drops a question whose options are all equal to total', () => {
    const d = dec([mk('start', 2, ['N-HOU', 'N-FOD'])]);
    expect(
      finalize(d, {
        counts: counts(10, { 'N-HOU': 10, 'N-FOD': 10 }),
      }).questions,
    ).toEqual([]);
  });
  it('a null total means not counted: needs questions are kept, without the total-0 drop', () => {
    const d = dec([mk('start', 2, ['N-HOU', 'N-FOD'])]);
    const r = finalize(d, {
      counts: { total: null, by_code: { 'N-HOU': 5, 'N-FOD': 3 } },
    });
    expect(r.questions).toHaveLength(1);
    const r2 = finalize(d, {
      counts: { total: null, by_code: null },
    });
    expect(r2.questions).toHaveLength(1);
  });
  it('keeps a 0-count option; total 0 drops needs', () => {
    const d = dec([mk('start', 2, ['N-HOU', 'N-FOD'])]);
    expect(
      finalize(d, {
        counts: counts(10, { 'N-HOU': 0 }),
      }).questions,
    ).toHaveLength(1);
    expect(finalize(d, { counts: counts(0, {}) }).questions).toEqual([]);
  });
  it('ranks by priority, caps at 3', () => {
    const d = withNeed(
      dec(
        [
          mk('narrow:1', 4, ['N-FOD-01', 'N-FOD-02'], 'needs', 0.1),
          mk('area:N-HOU', 3, ['N-HOU-01', 'N-HOU-02'], 'needs', 0.6),
          mk('urgency_ask', 1, ['U-1'], 'urgency', 0.3),
        ],
        {},
        'area',
      ),
    );
    const r = finalize(d, {
      counts: counts(10, {
        'N-FOD-01': 5,
        'N-FOD-02': 5,
        'N-HOU-01': 5,
        'N-HOU-02': 5,
        'N-HOU': 5,
        'N-FOD': 5,
      }),
    });
    // Rule R3 keeps the area questions only (narrow and start are dropped).
    expect(r.questions.map((q) => q.id)).toEqual(['area:N-HOU', 'urgency_ask']);
    const d2 = dec(
      [
        mk('area:N-B', 3, ['N-HOU-01', 'N-HOU-02']),
        mk('area:N-A', 3, ['N-FOD-01', 'N-FOD-02']),
        mk('area:N-C', 3, ['N-MON-01', 'N-MON-02']),
      ],
      {},
      'area',
    );
    const r2 = finalize(d2, {
      counts: counts(10, {
        'N-HOU-01': 9,
        'N-HOU-02': 1,
        'N-FOD-01': 6,
        'N-FOD-02': 4,
        'N-MON-01': 5,
        'N-MON-02': 5,
      }),
    });
    expect(r2.questions.map((q) => q.id)).toEqual([
      'area:N-C',
      'area:N-A',
      'area:N-B',
    ]);
  });
  it('does not mutate the decision', () => {
    const d = dec([mk('start', 2, ['N-HOU', 'N-FOD'])]);
    const before = JSON.stringify(d);
    finalize(d, {
      counts: counts(10, { 'N-HOU': 3, 'N-FOD': 0 }),
    });
    expect(JSON.stringify(d)).toBe(before);
  });
  it('carries rules_version', () => {
    expect(finalize(dec([]), { counts: counts(1, {}) }).rules_version).toBe(
      RULES_VERSION,
    );
  });
});

describe('numeric order', () => {
  const tier1Area = {
    'N-HOU': 0.95,
    'N-HOU-01': 0.4,
    'N-HOU-02': 0.4,
    'N-HOU-03': 0.4,
  };
  const withUrgency = (scores: Record<string, number>, u: number) =>
    sig(scores, {
      needs: {
        status: 'ok',
        scores,
      },
      urgency: { level: 'U-1', score: u },
    });
  const run = (signals: ReturnType<typeof sig>) =>
    finalize(decide(req(), signals), {
      counts: { total: 100, by_code: null, urgent: 10 },
    }).questions;

  it('a near-equal area question ranks before urgency_ask', () => {
    const ids = run(withUrgency(tier1Area, 0.9)).map((q) => q.id);
    expect(ids).toContain('urgency_ask');
    expect(ids.indexOf('area:N-HOU')).toBeLessThan(ids.indexOf('urgency_ask'));
  });
  it('a low-entropy area question ranks after urgency_ask', () => {
    const ids = run(
      withUrgency(
        {
          'N-HOU': 0.95,
          'N-HOU-01': 0.45,
          'N-HOU-02': 0.01,
          'N-HOU-03': 0.01,
        },
        0.85,
      ),
    ).map((q) => q.id);
    expect(ids.indexOf('urgency_ask')).toBeLessThan(ids.indexOf('area:N-HOU'));
  });
  it('the result split changes the order', () => {
    const d = dec(
      [
        mk('area:N-A', 3, ['N-HOU-01', 'N-HOU-02']),
        mk('area:N-B', 3, ['N-FOD-01', 'N-FOD-02']),
      ],
      {},
      'area',
    );
    const r = finalize(d, {
      counts: {
        total: 100,
        by_code: {
          'N-HOU-01': 1,
          'N-HOU-02': 0,
          'N-FOD-01': 50,
          'N-FOD-02': 50,
        },
      },
    });
    expect(r.questions.map((q) => q.id)).toEqual(['area:N-B', 'area:N-A']);
  });
  it('emergency stays first with a high-value area question present', () => {
    const signals = withUrgency(tier1Area, 0.9);
    signals.emergency = { status: 'ok', score: 0.9, floor_hit: false };
    const qs = run(signals);
    expect(qs[0].id).toBe('emergency');
    expect(qs.map((q) => q.id)).toContain('area:N-HOU');
  });
  it('priority is the band base plus value for every question', () => {
    for (const row of golden.rows) {
      const signals = sig(row.needs, {
        needs: {
          status: 'ok',
          scores: row.needs,
        },
        urgency: { level: 'U-1', score: 0.85 },
        emergency: {
          status: 'ok',
          score: row.emergency.score,
          floor_hit: row.emergency.floor_hit,
        },
      });
      for (const q of run(signals)) {
        expect(q.value).toBeGreaterThanOrEqual(0);
        expect(q.value).toBeLessThanOrEqual(0.999);
        expect(q.priority).toBeCloseTo(BAND_BASE[q.importance] + q.value, 3);
      }
    }
  });
});

describe('golden fixture', () => {
  const run = (row: (typeof golden.rows)[number]) =>
    decide(
      req(),
      sig(row.needs, {
        emergency: {
          status: 'ok',
          score: row.emergency.score,
          floor_hit: row.emergency.floor_hit,
        },
      }),
    );
  const row = (q: string) => golden.rows.find((r) => r.query === q);

  it('has 40 rows', () => expect(golden.rows).toHaveLength(40));

  it.each(golden.rows.map((r) => [r.query, r] as const))(
    'invariants: %s',
    (_q, r) => {
      const first = JSON.stringify(run(r));
      for (let i = 0; i < 1000; i++) expect(JSON.stringify(run(r))).toBe(first);
      const d = run(r);
      for (const q of d.candidates.filter(
        (c) => asksNeeds(c) && c.kind !== 'broaden',
      )) {
        for (const o of q.options) {
          expect(d.boost_needs).not.toContain(o.value);
        }
      }
      for (const c of d.boost_needs) {
        if (isTier1(c))
          expect(
            d.boost_needs.some((x) => isTier2(x) && tier1Of(x) === c),
          ).toBe(false);
      }
    },
  );

  it('food bank -> no needs candidate', () => {
    const d = run(row('food bank'));
    expect(
      d.candidates.filter((c) => asksNeeds(c) && c.kind !== 'broaden'),
    ).toEqual([]);
    expect(d.needs.find((n) => n.code === 'N-FOD-01').state).toBe('use');
  });
  it('mental health counseling -> area:N-MHS', () => {
    expect(
      run(row('mental health counseling')).candidates.map((c) => c.id),
    ).toEqual(['urgency_ask', 'area:N-MHS']);
  });
  it('knife -> emergency popup', () => {
    const d = run(row("he has a knife and he's outside"));
    expect(d.emergency_band).toBe('popup');
    expect(d.candidates[0].id).toBe('emergency');
  });
  it('help -> start question', () => {
    expect(run(row('help')).candidates.map((c) => c.id)).toContain('start');
  });
  it('NaN emergency score -> unknown band, not cacheable', () => {
    const d = decide(
      req(),
      sig({}, { emergency: { status: 'ok', score: NaN, floor_hit: false } }),
    );
    expect(d.emergency_band).toBe('unknown');
    expect(d.cacheable).toBe(false);
  });
});

describe('needs model failed, emergency still read (ADR 0037 item 3)', () => {
  it('floor_hit true with needs error gives at least band soft, with the emergency card', () => {
    const d = decide(
      req(),
      sig(
        {},
        {
          needs: { status: 'error' },
          emergency: { status: 'ok', score: 0.1, floor_hit: true },
        },
      ),
    );
    expect(['soft', 'popup']).toContain(d.emergency_band);
    expect(d.emergency_band).toBe('soft');
    expect(d.candidates[0].id).toBe('emergency');
    expect(d.needs).toEqual([]);
    expect(d.urgency.state).toBe('drop');
  });

  it('a high emergency score with needs error still gives popup', () => {
    const d = decide(
      req(),
      sig(
        {},
        {
          needs: { status: 'error' },
          emergency: { status: 'ok', score: 0.9, floor_hit: false },
        },
      ),
    );
    expect(d.emergency_band).toBe('popup');
  });
});

describe('non-finite need scores read as no score', () => {
  it('an Infinity need score is not used, boosted or offered', () => {
    const d = decide(req(), sig({ 'N-FOD-01': Infinity, 'N-HOU-01': 0.5 }));
    expect(d.needs.map((n) => n.code)).not.toContain('N-FOD-01');
    expect(d.boost_needs).not.toContain('N-FOD-01');
    expect(d.count_codes).not.toContain('N-FOD-01');
    for (const n of d.needs) {
      if (n.confidence !== undefined) {
        expect(Number.isFinite(n.confidence)).toBe(true);
      }
    }
    for (const s of Object.values(d.option_scores)) {
      expect(Number.isFinite(s)).toBe(true);
    }
  });
  it('a NaN Tier 2 score does not hide a real Tier 2 from the area rule', () => {
    // N-HOU-01 at 0.98 is above the kind cutoff (0.97), so the kind is clear
    // and no area question is built; a NaN elsewhere must not turn the max
    // into NaN.
    const d = decide(
      req(),
      sig({ 'N-HOU': 0.95, 'N-HOU-01': 0.98, 'N-FOD-01': NaN }),
    );
    expect(d.candidates.map((c) => c.reason)).not.toContain('area_only');
  });
  it('a NaN Tier 1 score never wins the starting areas', () => {
    const d = decide(req(), sig({ 'N-HOU': NaN, 'N-FOD': 0.6 }));
    const start = d.candidates.find((c) => c.id === 'start');
    expect(start?.options[0].value).toBe('N-FOD');
  });
});

describe('N-X is internal (ISS-2499)', () => {
  it('has no person-facing label', () => {
    expect(needText(NX).display).toBe('N-X');
    expect('nx' in LABELS).toBe(false);
  });
  it('finalize never sees an N-X option from decide', () => {
    const d = decide(
      req(),
      sig({ 'N-X': 0.9, 'N-HOU': 0.3, 'N-FOD': 0.2, 'N-MON': 0.1 }),
    );
    const r = finalize(d, {
      counts: { total: 10, by_code: null },
    });
    const all = r.questions.flatMap((q) => q.options.map((o) => o.value));
    expect(all).not.toContain('N-X');
  });
});

// Lucas 2026-11-13 (question 14): a tenant with AI classification off gets no
// need guess and no optional question, but the emergency check always runs.
describe('tenant AI classification off', () => {
  const off = { ai_classification: 'off' as const };
  const strong = {
    'N-HOU': 0.95,
    'N-HOU-01': 0.99,
    'N-FOD-01': 0.5,
    'N-FOD-02': 0.3,
  };
  const withAskUrgency = (emergencyScore = 0.001) =>
    sig(strong, {
      urgency: { level: 'U-1', score: 0.85 },
      emergency: { status: 'ok', score: emergencyScore, floor_hit: false },
    });

  it('the default (no setting) still guesses needs and asks', () => {
    const d = decide(req(), withAskUrgency());
    expect(d.needs.some((n) => n.source === 'inferred')).toBe(true);
    expect(d.candidates.length).toBeGreaterThan(0);
  });
  it('setting on behaves like the default', () => {
    expect(
      decide(req(), withAskUrgency(), { ai_classification: 'on' }),
    ).toEqual(decide(req(), withAskUrgency()));
  });
  it('off: no inferred need, no boost from the model, no question', () => {
    const d = decide(req(), withAskUrgency(), off);
    expect(d.needs).toEqual([]);
    expect(d.boost_needs).toEqual([]);
    expect(d.candidates).toEqual([]);
    expect(d.count_codes).toEqual([]);
    expect(d.option_scores).toEqual({});
    expect(d.nx).toBe(false);
  });
  it('off: the model urgency is not used or asked', () => {
    const sure = sig(strong, { urgency: { level: 'U-1', score: 0.99 } });
    const d = decide(req(), sure, off);
    expect(d.urgency).toEqual({
      value: 'U-X',
      source: 'default',
      state: 'drop',
    });
  });
  it('off: caller needs and caller urgency still count; no area question', () => {
    const d = decide(
      req({ needs: ['N-HOU'], urgency: 'U-2' }),
      withAskUrgency(),
      off,
    );
    expect(d.needs).toEqual([
      { code: 'N-HOU', state: 'use', source: 'caller' },
    ]);
    expect(d.boost_needs).toEqual(['N-HOU']);
    expect(d.urgency).toEqual({ value: 'U-2', source: 'caller', state: 'use' });
    expect(d.candidates).toEqual([]);
  });
  it.each([
    ['popup', 0.9],
    ['soft', 0.3],
  ])(
    'off: the %s emergency question and hotlines still appear',
    (band, score) => {
      const d = decide(req(), withAskUrgency(score), off);
      expect(d.emergency_band).toBe(band);
      expect(d.candidates.map((q) => q.id)).toEqual(['emergency']);
      expect(d.candidates[0].hotlines).toHaveLength(2);
      expect(d.cacheable).toBe(false);
    },
  );
  it('off: a failed emergency check still reads as band unknown', () => {
    const d = decide(
      req(),
      { needs: { status: 'error' }, emergency: { status: 'error' } },
      off,
    );
    expect(d.emergency_band).toBe('unknown');
    expect(d.cacheable).toBe(false);
  });
  it('off: caller U-0 still gets the hotline popup', () => {
    const d = decide(req({ urgency: 'U-0' }), withAskUrgency(), off);
    expect(d.candidates.map((q) => q.id)).toEqual(['emergency']);
    expect(d.candidates[0].options).toEqual([]);
  });
  it('off: a calm query is cacheable', () => {
    const d = decide(req(), withAskUrgency(), off);
    expect(d.emergency_band).toBe('none');
    expect(d.cacheable).toBe(true);
  });
  it('off: finalize keeps only the emergency question', () => {
    const d = decide(req(), withAskUrgency(0.9), off);
    const c = finalize(d, {
      counts: { total: 10, by_code: null },
    });
    expect(c.questions.map((q) => q.id)).toEqual(['emergency']);
  });
});
