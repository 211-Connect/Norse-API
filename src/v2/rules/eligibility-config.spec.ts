import { CUTOFFS, ELIGIBILITY_DEMOTE } from './config';
import {
  FALLBACK_CUTOFF,
  HEAD_DEV_THRESHOLDS,
  PARENT_CREDIT,
  SIBLING_CREDIT,
} from './eligibility-settings';
import mlBrokerThresholds from './fixtures/eligibility_dev_thresholds.json';

describe('eligibility settings', () => {
  it('has a step under 1 and a floor over 0', () => {
    expect(ELIGIBILITY_DEMOTE.step).toBeGreaterThan(0);
    expect(ELIGIBILITY_DEMOTE.step).toBeLessThan(1);
    expect(ELIGIBILITY_DEMOTE.floor).toBeGreaterThan(0);
  });

  it('uses the head dev thresholds per code and 0.5 for any other code', () => {
    expect(CUTOFFS.eligibility.byCode).toEqual(HEAD_DEV_THRESHOLDS);
    expect(CUTOFFS.eligibility.fallback).toBe(FALLBACK_CUTOFF);
    expect(FALLBACK_CUTOFF).toBe(0.5);
  });

  it('seeds the cutoffs from the dev thresholds in the ml-broker fixture', () => {
    expect(HEAD_DEV_THRESHOLDS).toEqual(mlBrokerThresholds.thresholds);
  });

  it('has fixed credits 0.7 and 0.35, the sibling credit not above the parent', () => {
    expect(PARENT_CREDIT).toBe(0.7);
    expect(SIBLING_CREDIT).toBe(0.35);
    expect(SIBLING_CREDIT).toBeLessThanOrEqual(PARENT_CREDIT);
  });
});
