import { placementOf } from './contract';
/* eslint-disable @typescript-eslint/no-require-imports */
import { decide, finalize } from './engine';
import { req } from '../../common/testing/v2-rules-helpers';
import { Question, RulesSignals } from './types';
import { contentWords } from '../../search/internal/text-matching/word-rarity';
import { modelText } from '../search/model-text';

/**
 * Question-order gold set (ISS-2697, rules engine).
 *
 * Fixture: 459 real, de-identified test queries (query text only, no user id),
 * each with the saved ml-broker scores (needs, urgency, emergency; Hydra
 * R4N-cal, ml-broker search-classification route, saved 2026-11-11) and the
 * acceptable question sequences from the answer key. The test calls no
 * service. Every option count is 10 of 100, as in the measurement run.
 *
 * The answer key is a draft. Lucas has not reviewed it yet. Rows #33
 * (careerlink berks), #38 (night shelters) and #40 (marianna pennsylvania) are
 * "key too strict" candidates: they stay as they are until he decides.
 *
 * MIN_PASS is the measured count on development. Raise it when the engine or
 * the models improve; a drop means the rules got worse (or the key changed).
 */
const MIN_PASS = 355;

/**
 * Measured count with blocking questions only (Lucas 2026-11-23). C3 (Lucas
 * 2026-12-14) asks a no-pre-tick kind question before the results; the draft
 * key still wants results first for those rows (387 to 364).
 */
const MEASURED_PASS = 364;

/**
 * Row ids (`i`) that fail on development when MIN_PASS was measured. Only
 * MIN_PASS blocks a merge. When a row's result differs from this list, the
 * test prints which rows changed, so a swap (some rows break, others get
 * fixed, the count holds) shows up in the run output instead of passing
 * silently. Update the list together with MEASURED_PASS.
 */
const KNOWN_FAILING = new Set([
  3, 6, 17, 21, 24, 26, 31, 34, 35, 42, 43, 46, 48, 52, 60, 62, 65, 71, 74, 80,
  85, 90, 93, 97, 98, 101, 110, 120, 121, 123, 132, 135, 138, 142, 143, 147,
  149, 153, 159, 162, 172, 174, 179, 180, 186, 191, 194, 196, 201, 205, 216,
  217, 219, 221, 228, 234, 236, 243, 256, 257, 259, 263, 264, 266, 273, 275,
  278, 281, 282, 291, 294, 300, 303, 304, 306, 307, 311, 327, 329, 330, 338,
  339, 341, 344, 351, 356, 364, 369, 372, 376, 384, 388, 394, 398, 417,
]);

interface Want {
  t: string;
  offer?: string[];
}
type Acc = {
  first?: string;
  needs_urgency_used?: string;
  uses_one_of?: string[];
  seq?: Want[];
};
interface Row {
  i: number;
  stratum: string;
  query: string;
  scores: Record<string, number>;
  nx: number;
  urgency: { level: 'U-1' | 'U-2' | 'U-3' | 'U-4'; score: number };
  emergency: {
    score: number;
    floor_hit: boolean;
    calm_context: boolean;
    dv_shelter: boolean;
  };
  acceptable: Acc[];
}
const fixture: { rows: Row[] } = require('./__fixtures__/gold-set.json');

const tok = (q: Question): string => {
  if (q.id === 'emergency') return 'emergency';
  if (q.id === 'urgency_today') return 'today';
  if (q.id === 'urgency_time') return 'time';
  if (q.id === 'start') return 'start';
  if (q.id.startsWith('area:')) return q.id;
  return 'narrow';
};
const itemOk = (w: Want, q: Question): boolean =>
  w.t === tok(q) &&
  (!w.offer || w.offer.some((c) => q.options.some((o) => o.value === c)));

function run(row: Row) {
  const signals: RulesSignals = {
    needs: { status: 'ok', scores: { ...row.scores, 'N-X': row.nx } },
    urgency: row.urgency,
    emergency: { status: 'ok', ...row.emergency },
  };
  const decision = decide(
    req({
      has_text: true,
      query: modelText(row.query),
      content_words: contentWords(row.query, 'en'),
    }),
    signals,
    {},
  );
  const byCode: Record<string, number> = {};
  for (const c of decision.count_codes) byCode[c] = 10;
  const clar = finalize(decision, {
    counts: { total: 100, by_code: byCode },
  });
  // A question counts as asked when it blocks (placement popup or
  // before_results) or is the crisis card. A question beside the results is
  // quiet, and the draft key lists asked questions only; `strict` keeps every
  // question.
  const crisisSignal = clar.questions.some((q) => q.type === 'emergency');
  const asked = (q: Question) =>
    q.type === 'emergency' || placementOf(q, crisisSignal) !== 'with_results';
  return {
    decision,
    questions: clar.questions.filter(asked),
    strict: clar.questions,
  };
}

function matches(acc: Acc, out: ReturnType<typeof run>): boolean {
  const qs = out.questions;
  if (acc.first !== undefined) return qs.length > 0 && tok(qs[0]) === acc.first;
  if (acc.needs_urgency_used !== undefined) {
    const u = out.decision.urgency;
    if (!(u.state === 'use' && u.value === acc.needs_urgency_used))
      return false;
  }
  if (acc.uses_one_of) {
    const used = acc.uses_one_of;
    if (
      !out.decision.needs.some(
        (n) => n.state === 'use' && used.includes(n.code),
      )
    )
      return false;
  }
  const seq = acc.seq ?? [];
  if (seq.length === qs.length && seq.every((w, k) => itemOk(w, qs[k])))
    return true;
  // A late narrow question (step >= 7, after a sure need) at the end is fine.
  const last = qs[qs.length - 1];
  if (last && last.step >= 7 && tok(last) === 'narrow') {
    const rest = qs.slice(0, -1);
    return (
      seq.length === rest.length && seq.every((w, k) => itemOk(w, rest[k]))
    );
  }
  return false;
}

describe('question-order gold set (459 real queries, saved scores)', () => {
  const results = fixture.rows.map((row) => {
    const out = run(row);
    return { row, out, ok: row.acceptable.some((a) => matches(a, out)) };
  });
  const pass = results.filter((r) => r.ok).length;

  it('has 459 unique queries', () => {
    expect(fixture.rows).toHaveLength(459);
    expect(new Set(fixture.rows.map((r) => r.query)).size).toBe(459);
  });

  it(`passes at least ${MIN_PASS} of 459`, () => {
    const strictPass = results.filter((r) =>
      r.row.acceptable.some((a) =>
        matches(a, { ...r.out, questions: r.out.strict }),
      ),
    ).length;
    console.log(
      `gold set: ${pass} of ${results.length} pass (blocking questions only); ${strictPass} with every question`,
    );
    expect(KNOWN_FAILING.size).toBe(459 - MEASURED_PASS);
    const regressed = results.filter(
      (r) => !r.ok && !KNOWN_FAILING.has(r.row.i),
    );
    const fixed = results.filter((r) => r.ok && KNOWN_FAILING.has(r.row.i));
    if (regressed.length || fixed.length) {
      const list = (rs: typeof results) =>
        rs.map((r) => `  #${r.row.i} ${r.row.query}`).join('\n');
      console.warn(
        `gold set rows changed against KNOWN_FAILING (not a failure):\n` +
          `now failing (${regressed.length}):\n${list(regressed)}\n` +
          `now passing (${fixed.length}):\n${list(fixed)}`,
      );
    }
    expect(pass).toBeGreaterThanOrEqual(MIN_PASS);
  });

  // Selected from the fixture, not from the engine's own band: if the engine
  // stops flagging a real emergency, the row still has to ask the question.
  it('emergency rows always get the emergency question first', () => {
    const emergencyRows = results.filter(
      (r) => r.row.stratum === 'A_emergency',
    );
    expect(emergencyRows).toHaveLength(26);
    const bad = results.filter((r) => {
      const band = r.out.decision.emergency_band;
      const expected =
        r.row.stratum === 'A_emergency' || band === 'popup' || band === 'soft';
      return expected && r.out.questions[0]?.id !== 'emergency';
    });
    expect(bad.map((r) => r.row.query)).toEqual([]);
  });

  it('only the known row hides every answer-key child behind Show more', () => {
    const hidden = results.flatMap(({ row, out }) => {
      const keyed = new Set(
        row.acceptable.flatMap((a) => [
          ...(a.uses_one_of ?? []),
          ...(a.seq ?? []).flatMap((w) => w.offer ?? []),
        ]),
      );
      return out.strict
        .filter((q) => q.id.startsWith('area:'))
        .filter((q) => {
          const right = q.options.filter((o) => keyed.has(o.value));
          return right.length > 0 && right.every((o) => o.secondary);
        })
        .map((q) => `#${row.i} ${row.query} ${q.id}`);
    });
    expect(hidden).toEqual(['#258 t i cant afford court cos area:N-LEG']);
  });

  it('never asks more than 3 questions', () => {
    expect(results.filter((r) => r.out.questions.length > 3)).toEqual([]);
  });
});
