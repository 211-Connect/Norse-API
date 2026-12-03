import {
  eligibilityWeights,
  ELIGIBILITY_SOURCE_FIELDS,
  EligibilityFields,
} from './eligibility-demote';

const SETTINGS = {
  step: 0.6,
  floor: 0.1,
  groups: [
    'E-VET',
    'E-DIS',
    'E-DIS-05:hiv',
    'E-DIS-05:cancer',
    'E-ID-02',
    'AGE-CHILD',
    'AGE-OLDER',
  ],
};

const labelled = (...restrictions: string[]): EligibilityFields => ({
  elig_status: 'labelled',
  elig_restrictions: restrictions,
});

const weightOf = (fields: EligibilityFields, values: string[] = []): number => {
  const w = eligibilityWeights(new Map([['a', fields]]), values, SETTINGS);
  return w.get('a') ?? 1;
};

describe('eligibilityWeights', () => {
  it('reads only the two label fields from ES', () => {
    expect([...ELIGIBILITY_SOURCE_FIELDS]).toEqual([
      'elig_status',
      'elig_restrictions',
    ]);
  });

  it('demotes an HIV-only service when no group is named', () => {
    expect(weightOf(labelled('E-DIS-05:hiv'))).toBeCloseTo(0.4);
  });

  it('is met when the named group matches a coded item', () => {
    expect(weightOf(labelled('E-VET-02'), ['E-VET'])).toBe(1);
  });

  it('treats a clause as OR over its items', () => {
    expect(weightOf(labelled('E-VET-01|E-DIS-02'), ['E-DIS'])).toBe(1);
  });

  it('adds unmet clauses and stops at the floor', () => {
    expect(weightOf(labelled('E-VET-01', 'E-DIS-05:hiv'))).toBeCloseTo(0.1);
  });

  it('does not demote a child service for a child query', () => {
    expect(weightOf(labelled('AGE:3-5'), ['AGE-CHILD'])).toBe(1);
  });

  it('never demotes a mid-age range', () => {
    expect(weightOf(labelled('AGE:18-24'))).toBe(1);
  });

  it('meets an open older range with the older group', () => {
    expect(weightOf(labelled('AGE:62-'), ['AGE-OLDER'])).toBe(1);
    expect(weightOf(labelled('AGE:62-'))).toBeCloseTo(0.4);
  });

  it('demotes an open child range without the child group', () => {
    expect(weightOf(labelled('AGE:-17'))).toBeCloseTo(0.4);
  });

  it('counts household and unknown codes as met', () => {
    expect(weightOf(labelled('E-HH-01'))).toBe(1);
    expect(weightOf(labelled('E-ZZ-99'))).toBe(1);
  });

  it('never demotes an E-CARE-01 string, with or without ages', () => {
    for (const item of ['E-CARE-01', 'E-CARE-01:60-', 'E-CARE-01:-17']) {
      expect(weightOf(labelled(item))).toBe(1);
      expect(weightOf(labelled(item), ['AGE-OLDER'])).toBe(1);
      expect(weightOf(labelled(item), ['AGE-CHILD'])).toBe(1);
    }
    expect(weightOf(labelled('E-CARE-01:60-|AGE:62-'))).toBe(1);
  });

  it('does not demote a code outside the configured groups', () => {
    const w = eligibilityWeights(new Map([['a', labelled('E-VET-01')]]), [], {
      ...SETTINGS,
      groups: ['E-DIS'],
    });
    expect(w.size).toBe(0);
  });

  it('does not demote a status other than labelled or bad fields', () => {
    expect(
      weightOf({ elig_status: 'unlabelled', elig_restrictions: ['E-VET-01'] }),
    ).toBe(1);
    expect(
      weightOf({
        elig_status: 'labelled',
        elig_restrictions: 'E-VET-01' as unknown as string[],
      }),
    ).toBe(1);
    expect(
      weightOf({
        elig_status: 'labelled',
        elig_restrictions: [7, null] as unknown as string[],
      }),
    ).toBe(1);
  });

  it('returns only ids with weight under 1', () => {
    const w = eligibilityWeights(
      new Map<string, EligibilityFields>([
        ['a', labelled('E-DIS-05:hiv')],
        ['b', labelled('E-HH-01')],
      ]),
      [],
      SETTINGS,
    );
    expect([...w.keys()]).toEqual(['a']);
  });
});
