import { RELATED_NEEDS } from './related-needs';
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
