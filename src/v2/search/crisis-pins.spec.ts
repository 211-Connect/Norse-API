import {
  CRISIS_DROP_GROUPS,
  CRISIS_LINE_CODES,
  crisisDropCodesFor,
  crisisPinsFor,
  dvContext,
} from './crisis-pins';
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

describe('crisisPinsFor with ranking', () => {
  const allDropCodes = CRISIS_DROP_GROUPS.flatMap((g) => g.codes);

  it('keeps the exact old object without ranking', () => {
    expect(crisisPinsFor(decisionWith('popup'), request(), signals())).toEqual({
      count: 3,
      preferSelfHarm: true,
    });
  });

  it('adds lines and every group code with ranking', () => {
    expect(
      crisisPinsFor(decisionWith('popup'), request(), signals(), {
        text: 'i dont want to be here',
      }),
    ).toEqual({
      count: 3,
      preferSelfHarm: true,
      lines: true,
      dropCodes: allDropCodes,
    });
  });

  it('still pins nothing for the soft band with ranking', () => {
    expect(
      crisisPinsFor(decisionWith('soft'), request(), signals(), { text: 'x' }),
    ).toBeUndefined();
  });

  it('omits dropCodes when the text names every group', () => {
    const text = 'hospice runaway funeral trash pickup and i want to die';
    const pins = crisisPinsFor(decisionWith('popup'), request(), signals(), {
      text,
    });
    expect(pins).toEqual({ count: 3, preferSelfHarm: true, lines: true });
  });
});

describe('crisisDropCodesFor', () => {
  const allDropCodes = CRISIS_DROP_GROUPS.flatMap((g) => g.codes);

  it('exports the two crisis line codes', () => {
    expect(CRISIS_LINE_CODES).toEqual(['RP-1500.1400-500', 'RP-1500.1400-800']);
  });

  it('keeps the hospice code out when the text names hospice', () => {
    const codes = crisisDropCodesFor('Hospice for my dad, i want to die');
    expect(codes).not.toContain('LT-3000');
    expect(codes).toContain('RP-1500.1400-700');
    expect(codes).toContain('TE-8920');
  });

  it('drops every group for a plain self-harm text', () => {
    expect(crisisDropCodesFor('i will kill myself')).toEqual(allDropCodes);
  });

  it('keeps the waste codes for "Trash pickup"', () => {
    const codes = crisisDropCodesFor('Trash pickup');
    expect(codes).not.toContain('TE-8920');
    expect(codes).not.toContain('BV-8900.1700-860');
    expect(codes).not.toContain('DD-1500.9535');
    expect(codes).toContain('LT-3000');
  });

  it('drops the waste codes when a person calls themself trash or waste', () => {
    for (const text of [
      'i feel like trash',
      'i am a waste of space',
      'i feel like garbage',
      'my life is a dump',
    ]) {
      expect(crisisDropCodesFor(text)).toContain('TE-8920');
    }
  });

  it('matches whole words only', () => {
    expect(crisisDropCodesFor('i feel wasted')).toContain('TE-8920');
    expect(crisisDropCodesFor('my mother ran away')).not.toContain(
      'RP-1500.1400-700',
    );
  });
});

describe('crisisPinsFor when the text names 988 or self-harm', () => {
  const abuseRead = () =>
    signals({
      needs: { status: 'ok', scores: { 'N-SAF': 0.9, 'N-MHS': 0.2 } },
    });
  const pinsFor = (text: string, ranked = true) =>
    crisisPinsFor(
      decisionWith('popup'),
      request(),
      abuseRead(),
      ranked ? { text } : undefined,
    );

  it.each(['self harm', '988', 'quiero hacerme daño'])(
    'puts 988 first for the G1 row "%s" with a safety read',
    (text) => {
      expect(pinsFor(text)).toMatchObject({
        preferSelfHarm: false,
        lines: true,
        nineEightEightFirst: true,
      });
    },
  );

  it.each([
    'Self-Harm',
    'i have been self harming',
    'selfharm',
    'call 988.',
    'quiero hacerme dano',
    'QUIERO HACERME DAÑO',
    'quiero lastimarme',
    'me quiero hacer daño',
    'me hago daño',
    'pienso en autolesionarme',
    'autolesión',
  ])('matches "%s"', (text) => {
    expect(pinsFor(text)?.nineEightEightFirst).toBe(true);
  });

  it.each([
    'my husband hits me',
    'mi pareja quiere hacerme daño',
    'él me quiere lastimar',
    'mi esposo me lastimó',
    'call 555-988-1234',
    'zip 19880',
    'myself harmony center',
  ])('leaves "%s" on the safety path', (text) => {
    expect(pinsFor(text)).not.toHaveProperty('nineEightEightFirst');
  });

  it('adds nothing without ranking', () => {
    expect(pinsFor('self harm', false)).toEqual({
      count: 3,
      preferSelfHarm: false,
    });
  });
});
