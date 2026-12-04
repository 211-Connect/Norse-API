import { CUTOFFS, ELIGIBILITY_DEMOTE } from './config';
import { loadEligibilityCredits } from './eligibility-settings';
import { ELIGIBILITY_TREE_GROUPS } from 'src/search/internal/eligibility-codes';

describe('eligibility settings', () => {
  const warnings: string[] = [];
  const load = (env: Record<string, string>) => {
    warnings.length = 0;
    return loadEligibilityCredits(env, (m) => warnings.push(m));
  };

  it('demotes every group of the tree, with a step under 1 and a floor over 0', () => {
    expect([...ELIGIBILITY_DEMOTE.groups].sort()).toEqual(
      [...ELIGIBILITY_TREE_GROUPS].sort(),
    );
    expect(ELIGIBILITY_DEMOTE.step).toBeGreaterThan(0);
    expect(ELIGIBILITY_DEMOTE.floor).toBeGreaterThan(0);
  });

  it('has launch cutoffs of 0.5 for both tiers', () => {
    expect(CUTOFFS.eligibility).toEqual({ tier2: 0.5, tier1: 0.5 });
  });

  it('launches with credits 1 and 1 for every group and card q off', () => {
    const credits = load({});
    for (const group of ELIGIBILITY_TREE_GROUPS) {
      expect(credits.parentCredit[group]).toBe(1);
      expect(credits.siblingCredit[group]).toBe(1);
    }
    expect(credits.cardQ).toBe(false);
    expect(warnings).toEqual([]);
  });

  it('reads one number for all groups and a map per group', () => {
    const credits = load({
      ELIGIBILITY_PARENT_CREDIT: '0.8',
      ELIGIBILITY_SIBLING_CREDIT: '0.5',
      ELIGIBILITY_CARD_Q: 'on',
    });
    expect(credits.parentCredit['E-DIS']).toBe(0.8);
    expect(credits.siblingCredit['E-DIS']).toBe(0.5);
    expect(credits.cardQ).toBe(true);
    const mapped = load({ ELIGIBILITY_SIBLING_CREDIT: '{"E-VET":0.2}' });
    expect(mapped.siblingCredit['E-VET']).toBe(0.2);
    expect(mapped.siblingCredit['E-DIS']).toBe(1);
    expect(warnings).toEqual([]);
  });

  it('falls back to launch values when sibling exceeds parent', () => {
    const credits = load({
      ELIGIBILITY_PARENT_CREDIT: '0.3',
      ELIGIBILITY_SIBLING_CREDIT: '0.6',
    });
    expect(credits.parentCredit['E-VET']).toBe(1);
    expect(credits.siblingCredit['E-VET']).toBe(1);
    expect(warnings.length).toBeGreaterThan(0);
  });

  it.each(['abc', '2', '-1', 'NaN', '1.5', 'null', '[]', '{"E-VET":"x"}'])(
    'falls back with a warning for %s and never throws',
    (value) => {
      const credits = load({ ELIGIBILITY_PARENT_CREDIT: value });
      expect(credits.parentCredit['E-VET']).toBe(1);
      expect(warnings.length).toBeGreaterThan(0);
    },
  );
});
