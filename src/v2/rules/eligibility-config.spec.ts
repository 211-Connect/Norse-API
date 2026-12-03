/* eslint-disable @typescript-eslint/no-require-imports */
import { ELIGIBILITY_DEMOTE, ELIGIBILITY_GROUP_VALUE } from './config';
import { ELIGIBILITY_GROUPS } from '../search/eligibility-signal';

const fixture: Record<
  string,
  string
> = require('./__fixtures__/eligibility-groups.json');

describe('eligibility group contract', () => {
  it('maps each group to the value in the shared fixture', () => {
    expect(ELIGIBILITY_GROUP_VALUE).toEqual(fixture);
  });

  it('names the same groups as the fixture', () => {
    expect([...ELIGIBILITY_GROUPS].sort()).toEqual(Object.keys(fixture).sort());
  });

  it('demotes every mapped value, with a step under 1 and a floor over 0', () => {
    expect([...ELIGIBILITY_DEMOTE.groups].sort()).toEqual(
      Object.values(fixture).sort(),
    );
    expect(ELIGIBILITY_DEMOTE.step).toBeGreaterThan(0);
    expect(ELIGIBILITY_DEMOTE.floor).toBeGreaterThan(0);
  });
});
