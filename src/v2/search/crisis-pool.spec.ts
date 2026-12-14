import { CRISIS_POOL, gradePool } from './crisis-pool';

describe('gradePool', () => {
  it('puts the higher crisisP first when fused scores are equal and grade is 1', () => {
    const hits = [
      { id: 'a', fused: 0.5, crisisP: 0.4 },
      { id: 'b', fused: 0.5, crisisP: 0.9 },
    ];
    expect(gradePool(hits, 1)).toEqual(['b', 'a']);
  });

  it('keeps the fused order at grade 0', () => {
    const hits = [
      { id: 'a', fused: 0.9, crisisP: 0.1 },
      { id: 'b', fused: 0.5, crisisP: 0.9 },
    ];
    expect(gradePool(hits, 0)).toEqual(['a', 'b']);
  });

  it.each([
    ['a string', '0.5'],
    ['NaN', Number.NaN],
    ['above 1', 1.5],
  ])('drops a hit whose crisisP is %s', (_label, crisisP) => {
    const hits = [
      { id: 'bad', fused: 0.9, crisisP },
      { id: 'ok', fused: 0.1, crisisP: 0.5 },
    ];
    expect(gradePool(hits, 0)).toEqual(['ok']);
  });

  it('counts a missing crisisP as 1 (no grade)', () => {
    const hits = [
      { id: 'a', fused: 0.5, crisisP: undefined },
      { id: 'b', fused: 0.5, crisisP: 0.5 },
    ];
    expect(gradePool(hits, 1)).toEqual(['a', 'b']);
  });

  it('keeps input order on a tie', () => {
    const hits = [
      { id: 'a', fused: 0.5, crisisP: 0.5 },
      { id: 'b', fused: 0.5, crisisP: 0.5 },
      { id: 'c', fused: 0.5 + 1e-13, crisisP: 0.5 },
    ];
    expect(gradePool(hits, 2)).toEqual(['a', 'b', 'c']);
  });
});

describe('CRISIS_POOL', () => {
  it('is global: cutoff 0.3 and grade 0.15', () => {
    expect(CRISIS_POOL).toEqual({ cutoff: 0.3, grade: 0.15 });
  });
});
