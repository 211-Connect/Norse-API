import { crisisRank } from './related-needs';

describe('crisis-first order', () => {
  it('ranks Mental Health, then Safety, then Substance Use; others after', () => {
    const rank = (c: string) => crisisRank(c);
    expect(rank('N-MHS-01')).toBeLessThan(rank('N-SAF-01'));
    expect(rank('N-SAF-04')).toBeLessThan(rank('N-MHS-03'));
    expect(rank('N-MHS-03')).toBeLessThan(rank('N-FOD-01'));
    expect(rank('N-FOD-01')).toBe(rank('N-HLT-02'));
    expect(rank('N-MHS')).toBeLessThan(rank('N-SAF'));
    expect(rank('N-SAF')).toBeLessThan(rank('N-FOD'));
  });
});
