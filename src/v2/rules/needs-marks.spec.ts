import { decide, finalize } from './engine';
import { childrenOf, TIER1_CODES } from './sune';
import { Decision, RulesRequest } from './types';
import { req, sig } from '../../common/testing/v2-rules-helpers';

const shelter = sig({ 'N-HOU': 0.95, 'N-HOU-04': 0.98 });
const imigration = sig({ 'N-TRN': 0.877 });
const soft = sig(
  { 'N-HOU': 0.95, 'N-HOU-04': 0.98 },
  {
    emergency: { status: 'ok', score: 0.3, floor_hit: false },
    urgency: { level: 'U-1', score: 0.85 },
  },
);
const unsureUrgency = sig(
  { 'N-HOU': 0.95, 'N-HOU-04': 0.98 },
  { urgency: { level: 'U-1', score: 0.85 } },
);

const shown = (d: Decision) =>
  finalize(d, {
    counts: {
      total: 100,
      by_code: Object.fromEntries(d.count_codes.map((c) => [c, 5])),
      urgent: 20,
    },
    match: 'spread',
  }).questions;
const idsOf = (d: Decision) => shown(d).map((q) => q.id);
const run = (o: Partial<RulesRequest>, s = shelter) => decide(req(o), s);
const optionsOf = (d: Decision, id: string) =>
  shown(d)
    .find((q) => q.id === id)
    ?.options.map((o) => o.value);

describe('needs marks: unanswered keeps the guess, a full mark list hides the question', () => {
  it('row 1: help, every area unanswered: no start question', () => {
    const d = run(
      { query: 'help', skipped_needs: [...TIER1_CODES] } as never,
      sig({}),
    );
    expect(idsOf(d)).not.toContain('start');
  });

  it('row 3: spread skipped: the start question lists all 16 areas', () => {
    const d = run(
      { skipped_needs: ['N-MON', 'N-HOU'] },
      sig({ 'N-MON': 0.5, 'N-HOU': 0.3 }),
    );
    expect(idsOf(d)).not.toContain('spread');
    expect(optionsOf(d, 'start')).toHaveLength(TIER1_CODES.length);
  });

  it('row 4: a guessed area with its kinds unanswered keeps the boost and drops the area question', () => {
    const d = run({ skipped_needs: childrenOf('N-TRN') }, imigration);
    expect(d.boost_needs).toContain('N-TRN');
    expect(idsOf(d)).not.toContain('area:N-TRN');
  });
});

describe('needs marks: a guessed area with every kind not needed', () => {
  it('row 4n: no boost, the start question offers the area again', () => {
    const d = run({ passed_needs: childrenOf('N-TRN') }, imigration);
    expect(d.boost_needs).not.toContain('N-TRN');
    expect(optionsOf(d, 'start')).toHaveLength(TIER1_CODES.length);
    expect(optionsOf(d, 'start')).toContain('N-TRN');
  });

  it('row 7c: shelter, None: no boost, the start question offers Housing', () => {
    const d = run({ passed_needs: childrenOf('N-HOU') });
    expect(d.boost_needs).not.toContain('N-HOU');
    expect(d.boost_needs).not.toContain('N-HOU-04');
    expect(optionsOf(d, 'start')).toContain('N-HOU');
  });

  it('row 5n: a picked area keeps its boost when every kind is not needed', () => {
    const d = run({ needs: ['N-HOU'], passed_needs: childrenOf('N-HOU') });
    expect(d.boost_needs).toContain('N-HOU');
    expect(idsOf(d)).not.toContain('area:N-HOU');
  });
});

describe('needs marks: an unticked guess stays unticked', () => {
  it('row 7b: guess N-HOU-04 not needed, other kinds unanswered: boost moves to the area', () => {
    const d = run({
      passed_needs: ['N-HOU-04'],
      skipped_needs: childrenOf('N-HOU').filter((c) => c !== 'N-HOU-04'),
    });
    expect(d.boost_needs).toContain('N-HOU');
    expect(d.boost_needs).not.toContain('N-HOU-04');
  });

  it('row 8b: kind picked, its area not needed: the level stays kind and urgency is asked', () => {
    const d = run({
      needs: ['N-HOU-04'],
      passed_needs: ['N-HOU'],
      skipped_needs: TIER1_CODES.filter((c) => c !== 'N-HOU'),
    });
    expect(d.need_level).toBe('kind');
    expect(d.candidates.some((q) => q.type === 'confirm_urgency')).toBe(true);
  });
});

describe('needs marks: urgency and crisis answers', () => {
  it('row 15: urgency U-X: the urgency question is not sent again', () => {
    const d = run({ urgency: 'U-X' }, unsureUrgency);
    expect(d.candidates.some((q) => q.type === 'confirm_urgency')).toBe(false);
  });

  it('row C1: crisis declined: no emergency question, urgency is asked next', () => {
    const d = run({ crisis_declined: true }, soft);
    expect(d.candidates.some((q) => q.type === 'emergency')).toBe(false);
    expect(idsOf(d)).toContain('urgency_ask');
  });

  it('row C2: crisis unanswered: no emergency question and no urgency question', () => {
    const d = run({ crisis_skipped: true }, soft);
    expect(d.candidates.some((q) => q.type === 'emergency')).toBe(false);
    expect(d.candidates.some((q) => q.type === 'confirm_urgency')).toBe(false);
  });

  it('row C3: urgency U-0 still builds the hotline question', () => {
    const d = run({ urgency: 'U-0' }, soft);
    expect(d.candidates.some((q) => q.type === 'emergency')).toBe(true);
  });
});
