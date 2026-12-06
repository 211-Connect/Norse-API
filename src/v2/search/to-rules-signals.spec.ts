import { SearchClassificationResponse } from 'src/ml-broker/ml-broker-http.service';
import { toRulesSignals } from './to-rules-signals';
import { classifyOutcomeOf } from './classify-outcome';

const body = (
  over: Partial<SearchClassificationResponse> = {},
): SearchClassificationResponse => ({
  model_version: 'mv-1',
  needs: {
    scores: [
      { code: 'N-HOU-02', tier: 'tier2', score: 0.98 },
      { code: 'N-HOU', tier: 'tier1', score: 0.9 },
      { code: 'N-X', tier: 'nx', score: 0.01 },
    ],
  },
  urgency: { level: 'U-2', score: 0.95 },
  emergency: {
    status: 'ok',
    score: 0.1,
    floor_hit: false,
    calm_context: null,
    dv_shelter: true,
  },
  ...over,
});

describe('toRulesSignals', () => {
  it('maps the score list to a map, null to undefined, urgency at the top level', () => {
    expect(toRulesSignals(body())).toEqual({
      modelVersion: 'mv-1',
      eligibility: { status: 'unknown', cause: 'missing' },
      scores: { 'N-HOU-02': 0.98, 'N-HOU': 0.9, 'N-X': 0.01 },
      signals: {
        needs: {
          status: 'ok',
          scores: { 'N-HOU-02': 0.98, 'N-HOU': 0.9, 'N-X': 0.01 },
        },
        urgency: { level: 'U-2', score: 0.95 },
        emergency: {
          status: 'ok',
          score: 0.1,
          floor_hit: false,
          calm_context: undefined,
          dv_shelter: true,
        },
      },
    });
  });

  it('urgency null (emergency_only) leaves no urgency key and empty need scores', () => {
    const { signals, scores } = toRulesSignals(
      body({ urgency: null, needs: { scores: [] } }),
    );
    expect(signals).not.toHaveProperty('urgency');
    expect(scores).toEqual({});
    expect(signals.needs).toEqual({ status: 'ok', scores: {} });
  });

  it('needs.status error maps to needs error with no urgency; emergency maps as normal', () => {
    const { signals, scores } = toRulesSignals(
      body({
        needs: { status: 'error', scores: [] },
        urgency: null,
        emergency: {
          status: 'ok',
          score: 0.1,
          floor_hit: true,
          calm_context: null,
          dv_shelter: null,
        },
      }),
    );
    expect(signals.needs).toEqual({ status: 'error' });
    expect(signals).not.toHaveProperty('urgency');
    expect(signals.emergency).toMatchObject({
      status: 'ok',
      score: 0.1,
      floor_hit: true,
    });
    expect(scores).toEqual({});
  });

  it('needs.status error ignores any scores or urgency sent with it', () => {
    const { signals, scores } = toRulesSignals(
      body({ needs: { status: 'error', scores: body().needs.scores } }),
    );
    expect(signals.needs).toEqual({ status: 'error' });
    expect(signals).not.toHaveProperty('urgency');
    expect(scores).toEqual({});
  });

  it('needs.status ok and a missing status (older ml-broker) both map to ok', () => {
    const ok = toRulesSignals(
      body({ needs: { status: 'ok', scores: body().needs.scores } }),
    );
    const missing = toRulesSignals(body());
    expect(ok.signals).toEqual(missing.signals);
    expect(ok.signals.needs.status).toBe('ok');
    expect(ok.signals.urgency).toEqual({ level: 'U-2', score: 0.95 });
  });

  it('carries true booleans through unchanged', () => {
    const { signals } = toRulesSignals(
      body({
        emergency: {
          status: 'ok',
          score: 0.99,
          floor_hit: true,
          calm_context: true,
          dv_shelter: false,
        },
      }),
    );
    expect(signals.emergency).toEqual({
      status: 'ok',
      score: 0.99,
      floor_hit: true,
      calm_context: true,
      dv_shelter: false,
    });
  });

  it('passes an emergency status error through with needs ok', () => {
    const result = toRulesSignals(
      body({
        emergency: {
          status: 'error',
          score: null,
          floor_hit: null,
          calm_context: null,
          dv_shelter: null,
        },
      }),
    );
    expect(result.signals.needs.status).toBe('ok');
    expect(result.signals.emergency).toEqual({
      status: 'error',
      score: undefined,
      floor_hit: undefined,
      calm_context: undefined,
      dv_shelter: undefined,
    });
    expect(result.modelVersion).toBe('mv-1');
  });

  it('maps a missing emergency block to status error', () => {
    expect(
      toRulesSignals(body({ emergency: undefined })).signals.emergency,
    ).toEqual({ status: 'error' });
  });

  it('maps an unknown emergency status to status error', () => {
    const emergency = {
      ...body().emergency,
      status: 'maybe',
    } as unknown as SearchClassificationResponse['emergency'];
    expect(toRulesSignals(body({ emergency })).signals.emergency).toEqual({
      status: 'error',
    });
  });

  it('reports a null model version when it is missing or not a string', () => {
    expect(
      toRulesSignals(body({ model_version: undefined })).modelVersion,
    ).toBeNull();
    expect(
      toRulesSignals(body({ model_version: 7 as unknown as string }))
        .modelVersion,
    ).toBeNull();
  });

  it('maps an empty score list to empty scores', () => {
    const result = toRulesSignals(body({ needs: { scores: [] } }));
    expect(result.scores).toEqual({});
    expect(result.signals.needs.scores).toEqual({});
  });
});

describe('toRulesSignals eligibility', () => {
  const withElig = (eligibility: unknown) =>
    toRulesSignals(
      body({ eligibility } as Partial<SearchClassificationResponse>),
    );
  const score = (code: string, tier: string, score: number) => ({
    code,
    tier,
    score,
  });

  it('names a code when its raw score reaches the cutoff of that code', () => {
    expect(
      withElig({
        status: 'ok',
        scores: [
          score('E-VET', 'tier1', 0.7333),
          score('E-DIS-05:hiv', 'tier2', 0.9),
          score('E-DIS', 'tier1', 0.5733),
          score('AGE-OLDER', 'tier2', 0.5),
          score('AGE-CHILD', 'tier2', 0.99),
          score('E-DIS-01', 'tier2', 0.9958),
        ],
      }).eligibility,
    ).toEqual({
      status: 'ok',
      codes: ['E-VET', 'E-DIS-05:hiv', 'E-DIS', 'E-DIS-01'],
    });
  });

  it('reads the ml-broker raw bodies (ml-broker tests/tasks/search_classification/test_router.py, wheelchair and below-threshold cases)', () => {
    expect(
      withElig({
        status: 'ok',
        scores: [
          { code: 'E-DIS', tier: 'tier1', score: 1.0 },
          { code: 'E-DIS-01', tier: 'tier2', score: 0.8 },
        ],
      }).eligibility,
    ).toEqual({ status: 'ok', codes: ['E-DIS'] });
    expect(
      withElig({
        status: 'ok',
        scores: [{ code: 'E-VET', tier: 'tier1', score: 0.3 }],
      }).eligibility,
    ).toEqual({ status: 'ok', codes: [] });
    expect(
      withElig({
        status: 'ok',
        scores: [{ code: 'AGE-CHILD', tier: 'tier2', score: 1.0 }],
      }).eligibility,
    ).toEqual({ status: 'ok', codes: ['AGE-CHILD'] });
  });

  it('names a tier2 code at exactly its cutoff', () => {
    expect(
      withElig({ status: 'ok', scores: [score('E-DIS-03', 'tier2', 0.5)] })
        .eligibility,
    ).toEqual({ status: 'ok', codes: ['E-DIS-03'] });
  });

  it('reads ok with no scores and drops duplicates', () => {
    expect(withElig({ status: 'ok', scores: [] }).eligibility).toEqual({
      status: 'ok',
      codes: [],
    });
    expect(
      withElig({
        status: 'ok',
        scores: [score('E-VET', 'tier1', 0.9), score('E-VET', 'tier1', 0.8)],
      }).eligibility,
    ).toEqual({ status: 'ok', codes: ['E-VET'] });
  });

  it('reads status error as unknown with cause error', () => {
    expect(withElig({ status: 'error', scores: [] }).eligibility).toEqual({
      status: 'unknown',
      cause: 'error',
    });
  });

  it('reads a missing field as unknown and leaves needs and emergency alone', () => {
    const plain = toRulesSignals(body());
    expect(plain.eligibility).toEqual({ status: 'unknown', cause: 'missing' });
    expect(plain.signals.needs.status).toBe('ok');
    expect(plain.signals.emergency?.status).toBe('ok');
  });

  it.each([
    [{ status: 'ok', scores: 'E-VET' }],
    [{ status: 'ok', scores: [{ code: 'E-VET' }] }],
    [{ status: 'ok', groups: ['VET'] }],
    [{ status: 'ok', scores: [{ code: 'E-VET', tier: 'tier1', score: 7 }] }],
    [{ status: 'ok', scores: [{ code: 'E-VET', tier: 'tier1', score: -0.1 }] }],
    [{ status: 'ok' }],
    ['text'],
  ])('reads %j as malformed without throwing', (value) => {
    expect(withElig(value).eligibility).toEqual({
      status: 'unknown',
      cause: 'malformed',
    });
  });

  it('reads status skipped (ml-broker, AI off) as no signal: ai_off, not a failure', () => {
    const result = withElig({ status: 'skipped', scores: [] });
    expect(result.eligibility).toEqual({ status: 'unknown', cause: 'ai_off' });
    expect(classifyOutcomeOf(result.signals)).toBe('ok');
  });

  it('keeps the outcome ok when only eligibility failed', () => {
    const result = withElig({ status: 'error', scores: [] });
    expect(classifyOutcomeOf(result.signals)).toBe('ok');
  });
});
