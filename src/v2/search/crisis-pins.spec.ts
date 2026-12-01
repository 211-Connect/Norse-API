import { crisisPinsFor, dvContext } from './crisis-pins';
import type { Decision, RulesRequest, RulesSignals } from '../rules/types';

const decisionWith = (band: Decision['emergency_band']) =>
  ({ emergency_band: band }) as Decision;

const request = (urgency?: RulesRequest['urgency']): RulesRequest => ({
  has_text: true,
  needs: [],
  passed_needs: [],
  clarify: 'auto',
  urgency,
});

const signals = (overrides: Partial<RulesSignals> = {}): RulesSignals => ({
  needs: { status: 'ok', scores: {} },
  emergency: { status: 'ok', score: 0.9 },
  ...overrides,
});

describe('dvContext', () => {
  it('is true when the emergency check reports a dv shelter', () => {
    expect(
      dvContext(
        signals({ emergency: { status: 'ok', score: 0.9, dv_shelter: true } }),
      ),
    ).toBe(true);
  });

  it('is true when N-SAF outscores N-MHS', () => {
    expect(
      dvContext(
        signals({
          needs: { status: 'ok', scores: { 'N-SAF': 0.9, 'N-MHS': 0.2 } },
        }),
      ),
    ).toBe(true);
  });

  it('is false when N-MHS outscores N-SAF', () => {
    expect(
      dvContext(
        signals({
          needs: { status: 'ok', scores: { 'N-SAF': 0.1, 'N-MHS': 0.8 } },
        }),
      ),
    ).toBe(false);
  });

  it('is false when the needs call failed, whatever the scores', () => {
    expect(
      dvContext(
        signals({
          needs: { status: 'error', scores: { 'N-SAF': 0.9, 'N-MHS': 0.2 } },
        }),
      ),
    ).toBe(false);
  });

  it('is false when the emergency check did not run', () => {
    expect(dvContext(signals({ emergency: null }))).toBe(false);
  });
});

describe('crisisPinsFor', () => {
  it('pins 3 services for the popup band and prefers self-harm services', () => {
    expect(crisisPinsFor(decisionWith('popup'), request(), signals())).toEqual({
      count: 3,
      preferSelfHarm: true,
    });
  });

  it('pins nothing for the soft band', () => {
    expect(
      crisisPinsFor(decisionWith('soft'), request(), signals()),
    ).toBeUndefined();
  });

  it('pins nothing for the none band', () => {
    expect(
      crisisPinsFor(decisionWith('none'), request(), signals()),
    ).toBeUndefined();
  });

  it('pins when the caller sent urgency U-0, even with band none', () => {
    expect(
      crisisPinsFor(decisionWith('none'), request('U-0'), signals()),
    ).toEqual({ count: 3, preferSelfHarm: true });
  });

  it('does not prefer self-harm in a dv shelter context', () => {
    expect(
      crisisPinsFor(
        decisionWith('popup'),
        request(),
        signals({ emergency: { status: 'ok', score: 0.9, dv_shelter: true } }),
      ),
    ).toEqual({ count: 3, preferSelfHarm: false });
  });

  it('does not prefer self-harm when N-SAF 0.9 beats N-MHS 0.2', () => {
    expect(
      crisisPinsFor(
        decisionWith('popup'),
        request(),
        signals({
          needs: { status: 'ok', scores: { 'N-SAF': 0.9, 'N-MHS': 0.2 } },
        }),
      ),
    ).toEqual({ count: 3, preferSelfHarm: false });
  });

  it('prefers self-harm when the needs call failed', () => {
    expect(
      crisisPinsFor(
        decisionWith('popup'),
        request(),
        signals({ needs: { status: 'error' } }),
      ),
    ).toEqual({ count: 3, preferSelfHarm: true });
  });
});
