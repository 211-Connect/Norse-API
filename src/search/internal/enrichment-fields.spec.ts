import { ELIGIBILITY_PRIVATE_FIELDS } from './eligibility-demote';
import { SEARCH_SOURCE_EXCLUDES } from './response-fields';
import { stripEnrichment, SUNE_ENRICHMENT_FIELDS } from './enrichment-fields';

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

  it('removes the eligibility label fields and excludes them from _source', () => {
    const labelled = {
      name: 'Shelter',
      elig_status: 'labelled',
      elig_restrictions: ['E-VET'],
      elig_specializes: ['E-VET'],
      elig_version: 'v1',
    };
    expect(stripEnrichment(labelled)).toEqual({ name: 'Shelter' });
    for (const f of ELIGIBILITY_PRIVATE_FIELDS) {
      expect(SEARCH_SOURCE_EXCLUDES).toContain(f);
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
