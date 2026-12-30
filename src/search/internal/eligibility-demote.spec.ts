import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { ELIGIBILITY_DEMOTE } from 'src/v2/rules/config';
import {
  eligibilityWeights,
  ELIGIBILITY_SOURCE_FIELDS,
  EligibilityFields,
} from './eligibility-demote';
import { treeCodeOf } from './eligibility-codes';
import { stripEnrichment } from './enrichment-fields';

const SETTINGS = {
  step: 0.6,
  floor: 0.1,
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
    expect(weightOf(labelled('E-VET-02'), ['E-VET-02'])).toBe(1);
  });

  it('treats a clause as OR over its items', () => {
    expect(weightOf(labelled('E-VET-01|E-DIS-02'), ['E-DIS-02'])).toBe(1);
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
  const weight = (fields: EligibilityFields, values: string[]): number =>
    eligibilityWeights(new Map([['a', fields]]), values, SETTINGS).get('a') ??
    1;

  it('gates on a bare E-DIS card for a non-disabled query', () => {
    expect(weight(labelled('E-DIS'), [])).toBeCloseTo(0.4);
    expect(weight(labelled('E-DIS'), ['E-VET'])).toBeCloseTo(0.4);
  });

  it('meets a bare E-DIS card with E-DIS or any child', () => {
    expect(weight(labelled('E-DIS'), ['E-DIS'])).toBe(1);
    expect(weight(labelled('E-DIS'), ['E-DIS-03'])).toBe(1);
  });

  it('applies the fixed sibling credit to a card Tier 2 with a sibling named', () => {
    expect(weight(labelled('E-DIS-02'), ['E-DIS-03'])).toBeCloseTo(
      1 - 0.6 * 0.65,
    );
  });

  it('lets a named child win over its named parent: deaf query vs E-DIS-01 card is a sibling miss', () => {
    expect(weight(labelled('E-DIS-01'), ['E-DIS-03', 'E-DIS'])).toBeCloseTo(
      1 - 0.6 * 0.65,
    );
  });

  it('treats value-suffixed codes of the E-DIS group as siblings', () => {
    const hivCard = labelled('E-DIS-05:hiv');
    expect(weight(hivCard, ['E-DIS-05:cancer'])).toBeCloseTo(1 - 0.6 * 0.65);
    expect(weight(hivCard, ['E-DIS-05:hiv'])).toBe(1);
  });

  it('applies the fixed parent credit when the query names only the parent', () => {
    expect(weight(labelled('E-DIS-02'), ['E-DIS'])).toBeCloseTo(1 - 0.6 * 0.3);
  });

  it('meets the same code with no miss', () => {
    expect(weight(labelled('E-DIS-02'), ['E-DIS-02'])).toBe(1);
  });

  it('applies the credits to every group, not only E-VET and E-DIS', () => {
    expect(weight(labelled('E-VET-01'), ['E-VET'])).toBeCloseTo(1 - 0.6 * 0.3);
    expect(weight(labelled('E-DIS-02'), ['E-DIS'])).toBeCloseTo(1 - 0.6 * 0.3);
  });

  it('ignores a code that is not in the tree', () => {
    expect(weight(labelled('E-ZZ-99'), [])).toBe(1);
  });

  it('takes the least miss over the items of a clause', () => {
    expect(weight(labelled('E-VET-01|E-DIS-02'), ['E-DIS-02'])).toBe(1);
    expect(weight(labelled('E-VET-01|E-DIS-02'), [])).toBeCloseTo(0.4);
  });
});

describe('dagster es_fields format', () => {
  const weightOf = (restriction: string, values: string[]) =>
    eligibilityWeights(
      new Map([['a', labelled(restriction)]]),
      values,
      SETTINGS,
    ).get('a') ?? 1;

  it.each([
    ['E-DIS-02|E-DIS-03', ['E-DIS-03'], 1],
    ['E-DIS-02|E-DIS-03', [], 0.4],
    ['AGE:62-', ['AGE-OLDER'], 1],
    ['AGE:62-', [], 0.4],
  ])('reads %s with query %j', (restriction, values, expected) => {
    expect(weightOf(restriction, values)).toBeCloseTo(expected);
  });
});

describe('identical card clauses count once', () => {
  const twice = weightOf(labelled('AGE:50-', 'AGE:50-'));
  it('row 180 shape: two identical age clauses demote like one', () => {
    expect(twice).toBeCloseTo(weightOf(labelled('AGE:50-')));
    expect(twice).toBeCloseTo(0.4);
  });

  it('same items in another order are the same clause', () => {
    expect(
      weightOf(labelled('E-VET-01|E-ID-02', 'E-ID-02|E-VET-01')),
    ).toBeCloseTo(weightOf(labelled('E-VET-01|E-ID-02')));
  });

  it('row 175 shape: different clauses still add', () => {
    expect(weightOf(labelled('E-ID-02', 'AGE:50-'))).toBeCloseTo(0.1);
    expect(weightOf(labelled('E-ID-02', 'AGE:60-'))).toBeCloseTo(0.1);
  });
});

describe('age ranges', () => {
  const LOWERED = 0.4;

  it.each([
    ['AGE:14-24', [], 1],
    ['AGE:14-24', ['AGE-CHILD'], 1],
    ['AGE:14-24', ['AGE-YOUTH'], 1],
    ['AGE:14-24', ['AGE-OLDER'], LOWERED],
    ['AGE:13-24', ['AGE-OLDER'], LOWERED],
    ['AGE:0-19', ['AGE-OLDER'], LOWERED],
    ['AGE:18-24', ['AGE-CHILD'], LOWERED],
    ['AGE:18-', ['AGE-CHILD'], LOWERED],
    ['AGE:18-', ['AGE-YOUTH'], 1],
    ['AGE:18-', ['AGE-OLDER'], 1],
    ['AGE:18-', ['AGE-CHILD', 'AGE-YOUTH'], 1],
    ['AGE:18-49', ['AGE-OLDER'], LOWERED],
    ['AGE:14-100', ['AGE-OLDER'], 1],
    ['AGE:62-', ['AGE-CHILD'], LOWERED],
    ['AGE:62-', ['AGE-YOUTH'], LOWERED],
    ['AGE:0-2', ['AGE-YOUTH'], 1],
  ])(
    'weighs a service for %s in a search that names %j as %d',
    (restriction, values, expected) => {
      expect(weightOf(labelled(restriction), values)).toBeCloseTo(expected);
    },
  );

  it.each([
    ['AGE:0-17', LOWERED],
    ['AGE:5-18', LOWERED],
    ['AGE:0-19', 1],
    ['AGE:18-', 1],
    ['AGE:49-', 1],
    ['AGE:50-', LOWERED],
    ['AGE:62-', LOWERED],
  ])(
    'with no age word lowers only children-only and older-only services: %s is %d',
    (restriction, expected) => {
      expect(weightOf(labelled(restriction))).toBeCloseTo(expected);
      expect(
        weightOf(labelled(restriction, 'E-VET-01'), ['E-VET-01']),
      ).toBeCloseTo(expected);
    },
  );

  it('meets a clause through its other item when the ages do not overlap', () => {
    const card = labelled('AGE:62-|E-DIS');
    expect(weightOf(card, ['AGE-YOUTH', 'E-DIS'])).toBe(1);
    expect(weightOf(card, ['AGE-YOUTH'])).toBeCloseTo(LOWERED);
  });
});

describe('eligibility tree copy', () => {
  const dagster = JSON.parse(
    readFileSync(
      join(__dirname, '..', '__fixtures__', 'dagster-elig-es-fields.json'),
      'utf8',
    ),
  );

  it('equals the dagster tree (sha1 recorded from dagster PR 841, no local path)', () => {
    const sha1 = createHash('sha1')
      .update(readFileSync(join(__dirname, 'eligibility-tree.json')))
      .digest('hex');
    expect(sha1).toBe(dagster.source.tree_sha1);
  });

  it('reads every row dagster es_fields wrote: each code is in the tree or is an age range, and a named one is met', () => {
    expect(dagster.rows.length).toBeGreaterThan(5);
    for (const { row, es_fields } of dagster.rows) {
      const clauses: string[] = es_fields.elig_restrictions ?? [];
      const codes = clauses
        .flatMap((clause) => clause.split('|'))
        .filter((code) => !/^AGE:(\d+-\d*|-\d+)$/.test(code));
      expect([row, codes.filter((code) => !treeCodeOf(code))]).toEqual([
        row,
        [],
      ]);
      const ages = ['AGE-CHILD', 'AGE-YOUTH', 'AGE-OLDER'];
      expect([row, weightOf(es_fields, [...codes, ...ages])]).toEqual([row, 1]);
    }
  });

  it.each([
    ['youth-14-24', 'AGE-YOUTH', 'AGE-OLDER'],
    ['child-5-18', 'AGE-CHILD', 'AGE-OLDER'],
    ['older-62', 'AGE-OLDER', 'AGE-CHILD'],
    ['adult-18-64', 'AGE-OLDER', 'AGE-CHILD'],
  ])(
    'reads the stated ages of dagster row %s: met by %s, lowered for %s',
    (name, met, missed) => {
      const { es_fields } = dagster.rows.find(
        (r: { row: string }) => r.row === name,
      );
      expect(weightOf(es_fields, [met])).toBe(1);
      expect(weightOf(es_fields, [missed])).toBeCloseTo(0.4);
    },
  );

  it('strips every elig_* and crisis_* name dagster writes from a response', () => {
    const written = new Set<string>(
      dagster.rows.flatMap((r: { es_fields: object }) =>
        Object.keys(r.es_fields),
      ),
    );
    expect(written.size).toBeGreaterThan(2);
    const source = Object.fromEntries([...written].map((k) => [k, 1]));
    expect(stripEnrichment({ name: 'x', ...source })).toEqual({ name: 'x' });
  });

  describe('fixed credits (parent 0.7, sibling 0.35)', () => {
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

    it('costs a query that names another group a full miss', () => {
      expect(launchWeight('E-DIS-05:hiv', ['E-VET'])).toBeCloseTo(0.4);
    });
  });
});
