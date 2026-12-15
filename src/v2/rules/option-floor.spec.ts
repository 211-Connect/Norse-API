import { decide, finalize } from './engine';
import { Decision } from './types';
import { req, sig } from '../../common/testing/v2-rules-helpers';

const food = (children: Record<string, number>) =>
  decide(req(), sig({ 'N-FOD': 0.9, ...children }));

const counted = (d: Decision, counts: Record<string, number> = {}) => ({
  total: 1000,
  by_code: Object.fromEntries(d.count_codes.map((c) => [c, counts[c] ?? 1])),
  urgent: 20,
});

const areaOptions = (d: Decision, counts?: Record<string, number>) =>
  finalize(d, { counts: counted(d, counts), match: 'spread' }).questions.find(
    (q) => q.id === 'area:N-FOD',
  ).options;

const primary = (d: Decision, counts?: Record<string, number>) =>
  areaOptions(d, counts)
    .filter((o) => !o.secondary)
    .map((o) => o.value);

describe('Tier 2 floor: weak area choices are secondary (d2612-acf8)', () => {
  it('below 0.12 is secondary after the top 2', () => {
    const d = food({ 'N-FOD-01': 0.3, 'N-FOD-02': 0.2, 'N-FOD-03': 0.1 });
    expect(primary(d)).toEqual(['N-FOD-01', 'N-FOD-02']);
    expect(areaOptions(d).length).toBeGreaterThan(2);
  });

  it('the top 2 stay primary when only one reaches 0.12', () => {
    const d = food({ 'N-FOD-01': 0.3, 'N-FOD-02': 0.01 });
    expect(primary(d)).toEqual(['N-FOD-01', 'N-FOD-02']);
  });

  it('a third option at 0.12 or more stays primary', () => {
    const d = food({ 'N-FOD-01': 0.3, 'N-FOD-02': 0.2, 'N-FOD-03': 0.12 });
    expect(primary(d)).toEqual(['N-FOD-01', 'N-FOD-02', 'N-FOD-03']);
  });

  it('no option reaches 0.12: only the options past rank 4 are secondary', () => {
    const d = food({ 'N-FOD-01': 0.05, 'N-FOD-02': 0.04 });
    const options = areaOptions(d);
    expect(options.length).toBeGreaterThan(4);
    expect(options.map((o) => !!o.secondary)).toEqual(
      options.map((_, i) => i >= 4),
    );
  });

  it('the cutoff reads the model confidence, not the count bonus', () => {
    const d = food({ 'N-FOD-01': 0.44, 'N-FOD-02': 0.4, 'N-FOD-03': 0.05 });
    const options = areaOptions(d, { 'N-FOD-03': 1000 });
    const boosted = options.find((o) => o.value === 'N-FOD-03');
    expect(boosted.score).toBeGreaterThan(0.12);
    expect(boosted.secondary).toBe(true);
  });

  it('while the danger signal is on, no choice is hidden', () => {
    const d = decide(
      req(),
      sig(
        { 'N-SAF': 0.99, 'N-SAF-01': 0.3 },
        { emergency: { status: 'ok', score: 0.3, floor_hit: false } },
      ),
    );
    const options = finalize(d, {
      counts: counted(d),
      match: 'spread',
    }).questions.find((q) => q.id === 'area:N-SAF').options;
    expect(options.length).toBeGreaterThan(4);
    expect(options.filter((o) => o.secondary)).toEqual([]);
  });

  it('only area questions mark options secondary', () => {
    const decisions = [
      decide(req(), sig({ 'N-FOD': 0.5, 'N-HOU': 0.4 })),
      decide(req(), sig({})),
      decide(
        req({ needs: ['N-FOD-02'] }),
        sig({ 'N-FOD': 0.99, 'N-HOU': 0.99, 'N-HOU-01': 0.984 }),
      ),
      decide(
        req(),
        sig(
          { 'N-FOD': 0.9 },
          { emergency: { status: 'ok', score: 0.9, floor_hit: false } },
        ),
      ),
    ];
    const others = decisions.flatMap((d) =>
      finalize(d, { counts: counted(d), match: 'spread' }).questions.filter(
        (q) => !q.id.startsWith('area:'),
      ),
    );
    expect(others.length).toBeGreaterThan(0);
    expect(others.flatMap((q) => q.options).filter((o) => o.secondary)).toEqual(
      [],
    );
  });
});
