import { SEARCH_SOURCE_EXCLUDES } from './response-fields';
import {
  ELIGIBILITY_FIELDS,
  stripEnrichment,
  SUNE_ENRICHMENT_FIELDS,
} from './enrichment-fields';

describe('stripEnrichment', () => {
  const source = {
    name: 'Shelter',
    sune_needs: ['N-HOU'],
    sune_need_weights: { 'N-HOU': 0.8 },
    sune_urgency_weights: { 'U-1': 0.9 },
    sune_scorecard_version: 'v1',
  };

  it('removes all enrichment fields and keeps the others', () => {
    const result = stripEnrichment(source);
    expect(result).toEqual({ name: 'Shelter' });
    for (const f of SUNE_ENRICHMENT_FIELDS)
      expect(result).not.toHaveProperty(f);
  });

  it('removes sune_urgency_weights (ISS-2867)', () => {
    expect(SUNE_ENRICHMENT_FIELDS).toContain('sune_urgency_weights');
    expect(stripEnrichment(source)).not.toHaveProperty('sune_urgency_weights');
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

describe('eligibility labels (elig_*)', () => {
  const doc = {
    name: 'Shelter',
    sune_needs: ['N-HOU'],
    elig_status: 'restricted',
    elig_version: 'v0',
    elig_restrictions: [{ code: 'veteran' }],
    elig_need_implied: ['N-HOU'],
    elig_age_min: 18,
    elig_age_max: 65,
  };

  it('strips every elig_* field, elig_need_implied included, from a hit source', () => {
    expect(stripEnrichment(doc)).toEqual({
      name: 'Shelter',
    });
    expect(ELIGIBILITY_FIELDS).toContain('elig_need_implied');
  });

  it('keeps elig_* out of the hybrid list request excludes, which v2 shares', () => {
    for (const f of ELIGIBILITY_FIELDS) {
      expect(SEARCH_SOURCE_EXCLUDES).not.toContain(f);
    }
  });

  it('leaves the raw document readable for v2 ranking', () => {
    stripEnrichment(doc);
    expect(doc.elig_restrictions).toEqual([{ code: 'veteran' }]);
    expect(doc.elig_age_min).toBe(18);
  });
});
