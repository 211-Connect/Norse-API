import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { ELIGIBILITY_DEMOTE } from 'src/v2/rules/config';
import { ELIGIBILITY_TREE_GROUPS } from './eligibility-codes';
import {
  ELIGIBILITY_PRIVATE_FIELDS,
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

describe('eligibilityWeights with the tier tree', () => {
  const withCredits = (
    parent: number,
    sibling: number,
    extra: Partial<typeof SETTINGS & { cardQ: boolean }> = {},
  ) => ({
    ...SETTINGS,
    parentCredit: Object.fromEntries(
      ELIGIBILITY_TREE_GROUPS.map((g) => [g, parent]),
    ),
    siblingCredit: Object.fromEntries(
      ELIGIBILITY_TREE_GROUPS.map((g) => [g, sibling]),
    ),
    ...extra,
  });
  const weight = (
    fields: EligibilityFields,
    values: string[],
    settings = withCredits(1, 1),
  ): number =>
    eligibilityWeights(new Map([['a', fields]]), values, settings).get('a') ??
    1;

  it('gates on a bare E-DIS card for a non-disabled query', () => {
    expect(weight(labelled('E-DIS'), [])).toBeCloseTo(0.4);
    expect(weight(labelled('E-DIS'), ['E-VET'])).toBeCloseTo(0.4);
  });

  it('meets a bare E-DIS card with E-DIS or any child', () => {
    expect(weight(labelled('E-DIS'), ['E-DIS'])).toBe(1);
    expect(weight(labelled('E-DIS'), ['E-DIS-03'])).toBe(1);
  });

  it('applies the sibling credit to a card Tier 2 with a sibling named', () => {
    const card = labelled('E-DIS-02');
    expect(weight(card, ['E-DIS-03'], withCredits(1, 0))).toBeCloseTo(0.4);
    expect(weight(card, ['E-DIS-03'], withCredits(1, 0.5))).toBeCloseTo(0.7);
    expect(weight(card, ['E-DIS-03'], withCredits(1, 1))).toBe(1);
  });

  it('never treats value-suffixed codes of one parent as siblings', () => {
    const hivCard = labelled('E-DIS-05:hiv');
    expect(weight(hivCard, ['E-DIS-05:cancer'], withCredits(1, 1))).toBeCloseTo(
      0.4,
    );
    expect(weight(hivCard, ['E-DIS-05:hiv'], withCredits(1, 1))).toBe(1);
  });

  it('applies the parent credit when the query names only the parent', () => {
    const card = labelled('E-DIS-02');
    expect(weight(card, ['E-DIS'], withCredits(0, 0))).toBeCloseTo(0.4);
    expect(weight(card, ['E-DIS'], withCredits(0.5, 0))).toBeCloseTo(0.7);
    expect(weight(card, ['E-DIS'], withCredits(1, 0))).toBe(1);
  });

  it('meets the same code with no miss at any credit', () => {
    expect(weight(labelled('E-DIS-02'), ['E-DIS-02'], withCredits(0, 0))).toBe(
      1,
    );
  });

  it('reads q only when card q is on', () => {
    const card = labelled('E-VET-01@0.5');
    expect(weight(card, [], withCredits(1, 1))).toBeCloseTo(0.4);
    expect(weight(card, [], withCredits(1, 1, { cardQ: true }))).toBeCloseTo(
      0.7,
    );
  });

  it('scales a credit miss by q when card q is on', () => {
    const card = labelled('E-DIS-02@0.5');
    expect(
      weight(card, ['E-DIS-03'], withCredits(1, 0.5, { cardQ: true })),
    ).toBeCloseTo(1 - 0.6 * 0.25);
  });

  it.each(['E-VET-01@abc', 'E-VET-01@', 'E-VET-01@1.5', 'E-VET-01@-0.2'])(
    'reads %s as q = 1',
    (item) => {
      expect(
        weight(labelled(item), [], withCredits(1, 1, { cardQ: true })),
      ).toBeCloseTo(0.4);
    },
  );

  it('reads an age item with a q suffix', () => {
    const settings = withCredits(1, 1, { cardQ: true });
    expect(weight(labelled('AGE:62-@0.95'), [], settings)).toBeCloseTo(
      1 - 0.6 * 0.95,
    );
    expect(weight(labelled('AGE:62-@0.95'), ['AGE-OLDER'], settings)).toBe(1);
  });

  it('ignores a code that is not in the tree', () => {
    expect(weight(labelled('E-ZZ-99@0.5'), [])).toBe(1);
  });

  it('takes the least miss over the items of a clause', () => {
    expect(weight(labelled('E-VET-01|E-DIS-02'), ['E-DIS-02'])).toBe(1);
    expect(weight(labelled('E-VET-01|E-DIS-02'), [])).toBeCloseTo(0.4);
  });
});

describe('dagster es_fields format', () => {
  const settings = { ...SETTINGS };
  const weightOf = (restriction: string, values: string[]) =>
    eligibilityWeights(
      new Map([['a', labelled(restriction)]]),
      values,
      settings,
    ).get('a') ?? 1;

  it.each([
    ['E-DIS-02|E-DIS-03', ['E-DIS-03'], 1],
    ['E-DIS-02|E-DIS-03', [], 0.4],
    ['AGE:62-', ['AGE-OLDER'], 1],
    ['AGE:62-', [], 0.4],
    ['E-VET-01@0.80', ['E-VET-01'], 1],
    ['E-VET-01@0.80', [], 0.4],
  ])('reads %s with query %j', (restriction, values, expected) => {
    expect(weightOf(restriction, values)).toBeCloseTo(expected);
  });
});

describe('eligibility tree copy', () => {
  const copy = join(__dirname, 'eligibility-tree.json');
  const dagsterCopy =
    '/Users/Wimbazu_1/02_Dev/04_c211/DagsterWorktree-elig-a/lib/enrichments/eligibility-tree.json';

  (existsSync(dagsterCopy) ? it : it.skip)(
    'equals the dagster tree byte for byte',
    () => {
      expect(readFileSync(copy).equals(readFileSync(dagsterCopy))).toBe(true);
    },
  );

  it('hides the new label fields from responses', () => {
    expect(ELIGIBILITY_PRIVATE_FIELDS).toEqual(
      expect.arrayContaining([
        'elig_codes',
        'elig_specializes_weights',
        'elig_specializes',
      ]),
    );
  });

  describe('launch credits (parent 0.7, sibling 0.35 for E-VET and E-DIS)', () => {
    const launchWeight = (restriction: string, values: string[]): number =>
      eligibilityWeights(
        new Map([['a', labelled(restriction)]]),
        values,
        ELIGIBILITY_DEMOTE,
      ).get('a') ?? 1;

    it('costs a parent-only query 0.3 of a miss', () => {
      expect(launchWeight('E-DIS-02', ['E-DIS'])).toBeCloseTo(1 - 0.6 * 0.3);
    });

    it('costs a sibling query 0.65 of a miss', () => {
      expect(launchWeight('E-VET-01', ['E-VET-02'])).toBeCloseTo(
        1 - 0.6 * 0.65,
      );
    });

    it('costs a query that names nothing in the family a full miss', () => {
      expect(launchWeight('E-DIS-02', [])).toBeCloseTo(0.4);
    });

    it('keeps a full miss for groups without a launch credit', () => {
      expect(launchWeight('E-DIS-05:hiv', ['E-VET'])).toBeCloseTo(0.4);
    });
  });
});
