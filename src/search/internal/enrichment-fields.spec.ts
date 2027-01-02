import { PRIVATE_SOURCE_EXCLUDES, stripEnrichment } from './enrichment-fields';
import { SEARCH_SOURCE_EXCLUDES } from './response-fields';

describe('stripEnrichment', () => {
  const source = {
    name: 'Shelter',
    sune_needs: ['N-HOU'],
    sune_need_weights: { 'N-HOU': 0.8 },
    sune_urgency_weights: { 'U-1': 0.9 },
    sune_scorecard_version: 'v1',
  };

  it('removes all enrichment fields and keeps the others', () => {
    expect(stripEnrichment(source)).toEqual({ name: 'Shelter' });
  });

  it('removes a sune_ field that no list names (ISS-3400)', () => {
    expect(
      stripEnrichment({ ...source, sune_area_weights: { HOU: 1 } }),
    ).toEqual({ name: 'Shelter' });
  });

  it('removes every crisis_* and elig_* name, known or new', () => {
    const withLabels = {
      ...source,
      crisis_p: 0.9,
      crisis_service: true,
      crisis_probability: 0.8,
      crisis_version: 'c1',
      elig_status: 'ok',
      elig_restrictions: ['E-AGE-01'],
      elig_specializes: [],
      elig_codes: ['E-AGE-01'],
      elig_specializes_weights: {},
      elig_need_implied: [],
      elig_age_min: 18,
      elig_age_max: 60,
      elig_version: 'e1',
      elig_future_field: 1,
    };
    expect(stripEnrichment(withLabels)).toEqual({ name: 'Shelter' });
  });

  it('keeps fields that only contain the prefix words', () => {
    const kept = {
      name: 'x',
      description_crisis_p: 1,
      eligibility: 'open',
      service_sune_note: 'n',
    };
    expect(stripEnrichment(kept)).toEqual(kept);
  });

  it('is one list: the _source excludes are the same names and prefixes', () => {
    expect(PRIVATE_SOURCE_EXCLUDES).toEqual(['sune_*', 'crisis_*', 'elig_*']);
    expect(SEARCH_SOURCE_EXCLUDES).toEqual(
      expect.arrayContaining(PRIVATE_SOURCE_EXCLUDES),
    );
  });

  it('strips whatever PRIVATE_SOURCE_EXCLUDES names, so one edit covers ES and the strip', () => {
    PRIVATE_SOURCE_EXCLUDES.push('ner_*', 'one_off');
    try {
      expect(stripEnrichment({ name: 'x', ner_tag: 1, one_off: 2 })).toEqual({
        name: 'x',
      });
    } finally {
      PRIVATE_SOURCE_EXCLUDES.splice(-2, 2);
    }
  });

  it('does not mutate the input', () => {
    stripEnrichment(source);
    expect(source.sune_needs).toEqual(['N-HOU']);
    expect(source.sune_scorecard_version).toBe('v1');
  });

  it('returns undefined for undefined input', () => {
    expect(stripEnrichment(undefined)).toBeUndefined();
  });
});
