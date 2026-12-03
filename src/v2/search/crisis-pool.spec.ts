import { crisisPoolSettingsOf, gradePool } from './crisis-pool';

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
    ['missing', undefined],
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

  it('keeps input order on a tie', () => {
    const hits = [
      { id: 'a', fused: 0.5, crisisP: 0.5 },
      { id: 'b', fused: 0.5, crisisP: 0.5 },
      { id: 'c', fused: 0.5 + 1e-13, crisisP: 0.5 },
    ];
    expect(gradePool(hits, 2)).toEqual(['a', 'b', 'c']);
  });
});

describe('crisisPoolSettingsOf', () => {
  const warn = jest.fn();
  beforeEach(() => warn.mockClear());

  it('uses the defaults and does not warn when the fields are absent', () => {
    expect(crisisPoolSettingsOf({}, warn)).toEqual({ cutoff: 0.2, grade: 0 });
    expect(crisisPoolSettingsOf(null, warn)).toEqual({
      cutoff: 0.2,
      grade: 0,
    });
    expect(
      crisisPoolSettingsOf(
        { crisis_cutoff: null, crisis_pool_grade: null },
        warn,
      ),
    ).toEqual({ cutoff: 0.2, grade: 0 });
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([5, -1])(
    'falls back to the default grade and warns once for %s',
    (grade) => {
      expect(crisisPoolSettingsOf({ crisis_pool_grade: grade }, warn)).toEqual({
        cutoff: 0.2,
        grade: 0,
      });
      expect(warn).toHaveBeenCalledTimes(1);
    },
  );

  it('falls back to the default cutoff and warns for a string', () => {
    const settings = crisisPoolSettingsOf(
      { crisis_cutoff: '0.3' as unknown as number },
      warn,
    );
    expect(settings.cutoff).toBe(0.2);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('keeps valid values', () => {
    expect(
      crisisPoolSettingsOf(
        { crisis_cutoff: 0.3, crisis_pool_grade: 0.5 },
        warn,
      ),
    ).toEqual({ cutoff: 0.3, grade: 0.5 });
    expect(warn).not.toHaveBeenCalled();
  });
});
