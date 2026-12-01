import {
  agesStatedInQuery,
  EligibilityFields,
  isRestrictedForQuery,
  traitsNamedByQuery,
} from './eligibility-demote';

const tagged = (
  restrictions: string[],
  extra: Partial<EligibilityFields> = {},
): EligibilityFields => ({
  elig_status: 'labelled',
  elig_restrictions: restrictions,
  ...extra,
});

describe('traitsNamedByQuery', () => {
  it.each([
    ['veteran', 'housing for veterans', 'veteran'],
    ['veteran es', 'ayuda para veteranos', 'veteran'],
    ['accent-insensitive', 'EJÉRCITO retirado', 'veteran'],
    ['child', 'daycare for my toddler', 'child'],
    ['child es', 'clínica para niños', 'child'],
    ['older', 'senior meals', 'older'],
    ['older es', 'ayuda adulto mayor', 'older'],
    ['hiv', 'HIV+ housing', 'hiv'],
    ['hiv es', 'vivienda VIH', 'hiv'],
    ['cancer', 'chemotherapy rides', 'cancer'],
    ['tribal', 'Alaska Native clinic', 'tribal'],
    ['disability', 'wheelchair repair', 'disability'],
    ['disability es', 'silla de ruedas', 'disability'],
  ])('%s: %s', (_n, query, trait) => {
    expect(traitsNamedByQuery(query).has(trait as never)).toBe(true);
  });

  it('matches whole words only: veterinarian is not a veteran', () => {
    expect(traitsNamedByQuery('veterinarian near me').size).toBe(0);
    expect(traitsNamedByQuery('vetiver garden').size).toBe(0);
  });

  it('senior center job names the older group and nothing else', () => {
    expect([...traitsNamedByQuery('senior center job')]).toEqual(['older']);
  });

  it('names nothing for a generic query', () => {
    expect(traitsNamedByQuery('i can not afford a house').size).toBe(0);
    expect(traitsNamedByQuery('shelter near me').size).toBe(0);
  });
});

describe('agesStatedInQuery', () => {
  it.each([
    ['i am 67', [67]],
    ["i'm 16", [16]],
    ['my 8 year old needs glasses', [8]],
    ['8-year-old dentist', [8]],
    ['tengo 70 años', [70]],
    ['I’m 67', [67]],
    ['my 8 month old needs formula', [0]],
    ['3 bedroom apartment', []],
    ['open until 5 years', [5]],
  ])('%s', (query, ages) => {
    expect(agesStatedInQuery(query)).toEqual(ages);
  });
});

describe('isRestrictedForQuery', () => {
  const generic = 'help paying rent';

  it.each([
    ['veteran', ['E-VET'], 'veterans housing'],
    ['hiv', ['E-DIS-06'], 'HIV housing'],
    ['cancer', ['E-DIS-05:cancer'], 'cancer rides'],
    ['tribal', ['E-ID-02'], 'native american help'],
    ['disability', ['E-DIS-01'], 'disabled housing'],
  ])('%s: demoted unless named', (_n, clause, named) => {
    expect(isRestrictedForQuery(tagged(clause), generic)).toBe(true);
    expect(isRestrictedForQuery(tagged(clause), named)).toBe(false);
  });

  it('veterinarian does not meet the veteran clause', () => {
    expect(isRestrictedForQuery(tagged(['E-VET']), 'veterinarian')).toBe(true);
  });

  it('child-only service: demoted for the default adult', () => {
    const f = tagged([], { elig_age_max: 17 });
    expect(isRestrictedForQuery(f, generic)).toBe(true);
    expect(isRestrictedForQuery(f, 'help for my kids')).toBe(false);
    expect(isRestrictedForQuery(f, 'my 8 year old')).toBe(false);
    expect(isRestrictedForQuery(f, 'i am 30')).toBe(true);
  });

  it('older-only service: demoted for the default adult', () => {
    const f = tagged([], { elig_age_min: 60 });
    expect(isRestrictedForQuery(f, generic)).toBe(true);
    expect(isRestrictedForQuery(f, 'senior center job')).toBe(false);
    expect(isRestrictedForQuery(f, 'i am 67')).toBe(false);
    expect(isRestrictedForQuery(f, 'i am 40')).toBe(true);
  });

  it('adults 18 and older and young adults 18 to 25 never demote', () => {
    expect(
      isRestrictedForQuery(tagged([], { elig_age_min: 18 }), generic),
    ).toBe(false);
    expect(
      isRestrictedForQuery(
        tagged([], { elig_age_min: 18, elig_age_max: 25 }),
        generic,
      ),
    ).toBe(false);
  });

  it('a two-value clause is met by either value', () => {
    const f = tagged(['E-AGE-06|E-DIS-01'], { elig_age_min: 55 });
    expect(isRestrictedForQuery(f, generic)).toBe(true);
    expect(isRestrictedForQuery(f, 'wheelchair ramp')).toBe(false);
    expect(isRestrictedForQuery(f, 'i am 70')).toBe(false);
  });

  it('two clauses are both required', () => {
    const f = tagged(['E-VET', 'E-DIS-01']);
    expect(isRestrictedForQuery(f, 'veteran housing')).toBe(true);
    expect(isRestrictedForQuery(f, 'disabled veteran housing')).toBe(false);
  });

  it('need-implied clauses are ignored', () => {
    expect(
      isRestrictedForQuery(
        tagged(['E-DIS-06'], { elig_need_implied: ['E-DIS-06'] }),
        generic,
      ),
    ).toBe(false);
  });

  it.each([
    ['abstain', { elig_status: 'abstain', elig_restrictions: ['E-VET'] }],
    ['pending', { elig_status: 'pending', elig_restrictions: ['E-VET'] }],
    ['error', { elig_status: 'error', elig_restrictions: ['E-VET'] }],
    ['open', { elig_status: 'open' }],
    ['no fields', {}],
    [
      'restrictions not an array',
      { elig_status: 'labelled', elig_restrictions: 'E-VET' as never },
    ],
    ['unknown value', tagged(['E-ID-03:women'])],
    ['unknown value in a two-value clause', tagged(['E-VET|E-ID-03:women'])],
  ])('unknown changes nothing: %s', (_n, f) => {
    expect(isRestrictedForQuery(f as EligibilityFields, generic)).toBe(false);
  });

  it('undefined fields change nothing', () => {
    expect(isRestrictedForQuery(undefined, generic)).toBe(false);
  });
});
