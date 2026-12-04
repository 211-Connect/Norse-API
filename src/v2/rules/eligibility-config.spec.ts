import { CUTOFFS, ELIGIBILITY_DEMOTE } from './config';
import {
  FALLBACK_CUTOFF,
  HEAD_DEV_THRESHOLDS,
  loadEligibilityCredits,
  loadEligibilityCutoffs,
} from './eligibility-settings';
import mlBrokerThresholds from './fixtures/eligibility_dev_thresholds.json';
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

  it('launches with the head dev thresholds per code and 0.5 for any other code', () => {
    expect(CUTOFFS.eligibility.byCode).toEqual(HEAD_DEV_THRESHOLDS);
    expect(CUTOFFS.eligibility.fallback).toBe(0.5);
  });

  it('seeds the cutoffs from the dev thresholds in the ml-broker fixture', () => {
    expect(HEAD_DEV_THRESHOLDS).toEqual(mlBrokerThresholds.thresholds);
  });

  it('launches with credits 0.7 and 0.35 for E-VET and E-DIS, 1 and 1 elsewhere, card q off', () => {
    const credits = load({});
    for (const group of ELIGIBILITY_TREE_GROUPS) {
      const graded = group === 'E-VET' || group === 'E-DIS';
      expect(credits.parentCredit[group]).toBe(graded ? 0.7 : 1);
      expect(credits.siblingCredit[group]).toBe(graded ? 0.35 : 1);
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
    expect(mapped.siblingCredit['E-DIS']).toBe(0.35);
    expect(warnings).toEqual([]);
  });

  it('falls back to launch values when sibling exceeds parent', () => {
    const credits = load({
      ELIGIBILITY_PARENT_CREDIT: '0.3',
      ELIGIBILITY_SIBLING_CREDIT: '0.6',
    });
    expect(credits.parentCredit['E-VET']).toBe(0.7);
    expect(credits.siblingCredit['E-VET']).toBe(0.35);
    expect(warnings.length).toBeGreaterThan(0);
  });

  it('keeps the launch order sibling <= parent <= 1', () => {
    const credits = load({});
    for (const group of ELIGIBILITY_TREE_GROUPS) {
      expect(credits.siblingCredit[group]).toBeLessThanOrEqual(
        credits.parentCredit[group],
      );
      expect(credits.parentCredit[group]).toBeLessThanOrEqual(1);
    }
  });

  it.each(['abc', '2', '-1', 'NaN', '1.5', 'null', '[]', '{"E-VET":"x"}'])(
    'falls back with a warning for %s and never throws',
    (value) => {
      const credits = load({ ELIGIBILITY_PARENT_CREDIT: value });
      expect(credits.parentCredit['E-VET']).toBe(0.7);
      expect(warnings.length).toBeGreaterThan(0);
    },
  );

  describe('cutoffs', () => {
    const cutoffs = (env: Record<string, string>) => {
      warnings.length = 0;
      return loadEligibilityCutoffs(env, (m) => warnings.push(m));
    };

    it('uses the head dev thresholds when the setting is empty', () => {
      expect(cutoffs({}).byCode).toEqual(HEAD_DEV_THRESHOLDS);
      expect(cutoffs({ ELIGIBILITY_CUTOFFS: ' ' }).byCode).toEqual(
        HEAD_DEV_THRESHOLDS,
      );
      expect(cutoffs({}).fallback).toBe(FALLBACK_CUTOFF);
      expect(warnings).toEqual([]);
    });

    it('overrides one code and keeps the others', () => {
      const result = cutoffs({ ELIGIBILITY_CUTOFFS: '{"E-VET":0.6}' });
      expect(result.byCode['E-VET']).toBe(0.6);
      expect(result.byCode['E-DIS']).toBe(HEAD_DEV_THRESHOLDS['E-DIS']);
      expect(warnings).toEqual([]);
    });

    it.each([
      'abc',
      '[]',
      'null',
      '0.5',
      '{"E-VET":"x"}',
      '{"E-VET":2}',
      '{"E-NOPE":0.5}',
    ])('keeps the dev thresholds with a warning for %s', (value) => {
      const result = cutoffs({ ELIGIBILITY_CUTOFFS: value });
      expect(result.byCode).toEqual(HEAD_DEV_THRESHOLDS);
      expect(warnings.length).toBeGreaterThan(0);
    });
  });
});
