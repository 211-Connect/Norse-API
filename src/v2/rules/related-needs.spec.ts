import { crisisRank, RELATED_NEEDS } from './related-needs';
import { TIER2_CODES, tier1Of } from './sune';

describe('related needs map', () => {
  it('has a row for every tier 2 need and no unknown source', () => {
    expect(Object.keys(RELATED_NEEDS).sort()).toEqual([...TIER2_CODES].sort());
  });
  it('offers at most 3 known needs, each in another area, none twice, none itself', () => {
    for (const [source, targets] of Object.entries(RELATED_NEEDS)) {
      expect(targets.length).toBeLessThanOrEqual(3);
      const codes = targets.map((t) => t.code);
      expect(new Set(codes).size).toBe(codes.length);
      for (const t of targets) {
        expect(TIER2_CODES).toContain(t.code);
        expect(t.code).not.toBe(source);
        expect(tier1Of(t.code)).not.toBe(tier1Of(source));
        expect(t.reason.length).toBeGreaterThan(0);
      }
    }
  });
});

describe('crisis-first order', () => {
  it('ranks Mental Health, then Safety, then Substance Use; others after', () => {
    const rank = (c: string) => crisisRank(c);
    expect(rank('N-MHS-01')).toBeLessThan(rank('N-SAF-01'));
    expect(rank('N-SAF-04')).toBeLessThan(rank('N-MHS-03'));
    expect(rank('N-MHS-03')).toBeLessThan(rank('N-FOD-01'));
    expect(rank('N-FOD-01')).toBe(rank('N-HLT-02'));
  });
});
