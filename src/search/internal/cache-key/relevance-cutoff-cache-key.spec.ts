import { relevanceCutoffCacheKey } from './relevance-cutoff-cache-key';

const base = {
  tenantId: 'tenant-a',
  lang: 'en',
  queryStr: 'free dental care',
  filters: { category: ['health'] },
  taxonomies: ['LV-1600'],
  coords: [-122.03, 36.97],
  distance: 25,
  age: undefined,
  geoType: undefined,
  organizationId: undefined,
  geometry: null,
  pinnedMode: 'boost',
};

describe('relevanceCutoffCacheKey', () => {
  it('is stable for identical inputs', () => {
    expect(relevanceCutoffCacheKey(base)).toBe(relevanceCutoffCacheKey(base));
  });

  it('carries tenant and language in the clear', () => {
    expect(relevanceCutoffCacheKey(base)).toMatch(
      /^search:cutoff:tenant-a:en:/,
    );
  });

  // The probe scores differently under v2 ranking, so a v1 probe must never be
  // served to v2. The v1 string stays exactly as it was before the switch.
  it('keeps the v1 key unchanged and separates v2', () => {
    const v1 = relevanceCutoffCacheKey(base);

    expect(relevanceCutoffCacheKey({ ...base, rankingVersion: 'v1' })).toBe(v1);
    expect(v1).not.toContain(':v2');
    const v2 = relevanceCutoffCacheKey({ ...base, rankingVersion: 'v2' });
    expect(v2).not.toBe(v1);
    expect(v2).toBe(`${v1}:v2`);
  });

  // The probe drops the pinned boost clause entirely under `ignore`, which
  // moves every score and can move the elbow. Keyed together, a tenant that
  // changed its pinned_resources_mode was served a probe decided under the old
  // mode until the entry expired.
  it('separates pinned_resources_mode, because the probe scores differently under it', () => {
    expect(relevanceCutoffCacheKey({ ...base, pinnedMode: 'ignore' })).not.toBe(
      relevanceCutoffCacheKey({ ...base, pinnedMode: 'boost' }),
    );
  });

  it.each([
    ['queryStr', { queryStr: 'legal aid' }],
    ['filters', { filters: { category: ['legal'] } }],
    ['taxonomies', { taxonomies: ['FT-3200'] }],
    ['coords', { coords: [-93.1, 44.9] }],
    ['distance', { distance: 50 }],
    ['organizationId', { organizationId: 'org-1' }],
  ])('separates a change in %s', (_label, override) => {
    expect(relevanceCutoffCacheKey({ ...base, ...override })).not.toBe(
      relevanceCutoffCacheKey(base),
    );
  });

  // Deliberate: the cut is a property of the result set, not of the page or of
  // the order the caller wants the survivors in. Pages 2..n must reuse one
  // probe or the kept set drifts between pages.
  it('ignores page, limit and sort', () => {
    const withPaging = {
      ...base,
      page: 3,
      limit: 50,
      sort: 'distance',
    } as unknown as typeof base;

    expect(relevanceCutoffCacheKey(withPaging)).toBe(
      relevanceCutoffCacheKey(base),
    );
  });

  // Option A (ISS-2499): the probe applies the need boost, so the needs and
  // their scores move the cut. With no needs the key is the old string.
  it('separates the active needs and their scores, and ignores their order', () => {
    const fod = { code: 'N-FOD-01', tier: 'tier2', score: 0.98 };
    const hou = { code: 'N-HOU-01', tier: 'tier2', score: 0.98 };
    const key = (needs?: any[]) => relevanceCutoffCacheKey({ ...base, needs });

    expect(key([fod])).not.toBe(key());
    expect(key([fod])).not.toBe(key([hou]));
    expect(key([fod])).not.toBe(key([{ ...fod, score: 0.99 }]));
    expect(key([fod])).not.toBe(key([{ ...fod, tier: 'tier1' }]));
    expect(key([fod, hou])).toBe(key([hou, fod]));
    expect(key([])).toBe(key());
    expect(key()).toBe(relevanceCutoffCacheKey(base));
  });

  it('separates the crisis drop codes, and ignores their order', () => {
    const key = (dropCodes?: string[]) =>
      relevanceCutoffCacheKey({ ...base, dropCodes });

    expect(key(['TE-8920'])).not.toBe(key());
    expect(key(['TE-8920', 'LT-3000'])).toBe(key(['LT-3000', 'TE-8920']));
    expect(key([])).toBe(key());
    expect(key()).toBe(relevanceCutoffCacheKey(base));
  });

  it('separates a crisis-ranking search, and leaves the flag-off key as it was', () => {
    const on = relevanceCutoffCacheKey({ ...base, crisisRanking: true });
    expect(on).not.toBe(relevanceCutoffCacheKey(base));
    expect(relevanceCutoffCacheKey({ ...base })).toBe(
      relevanceCutoffCacheKey(base),
    );
  });
});
