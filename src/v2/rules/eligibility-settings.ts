import { Logger } from '@nestjs/common';
import { ELIGIBILITY_TREE_GROUPS } from 'src/search/internal/eligibility-codes';

export const LAUNCH_PARENT_CREDIT = 0.7;
export const LAUNCH_SIBLING_CREDIT = 0.35;
export const LAUNCH_CREDIT_GROUPS: readonly string[] = ['E-VET', 'E-DIS'];
const NO_CREDIT_LAUNCH = 1;

export const FALLBACK_CUTOFF = 0.5;
export const HEAD_DEV_THRESHOLDS: Readonly<Record<string, number>> = {
  'E-VET': 0.5546,
  'E-VET-01': 0.6597,
  'E-VET-02': 0.7312,
  'E-DIS': 0.5733,
  'E-DIS-01': 0.9958,
  'E-DIS-02': 0.9736,
  'E-DIS-03': 0.3446,
  'E-DIS-05:hiv': 0.7491,
  'E-DIS-05:cancer': 0.6496,
  'E-ID-02': 0.3158,
  'AGE-CHILD': 0.9931,
  'AGE-OLDER': 0.573,
};

const launchParentCredit = (group: string): number =>
  LAUNCH_CREDIT_GROUPS.includes(group)
    ? LAUNCH_PARENT_CREDIT
    : NO_CREDIT_LAUNCH;
const launchSiblingCredit = (group: string): number =>
  LAUNCH_CREDIT_GROUPS.includes(group)
    ? LAUNCH_SIBLING_CREDIT
    : NO_CREDIT_LAUNCH;

export interface EligibilityCutoffs {
  fallback: number;
  byCode: Readonly<Record<string, number>>;
}

export interface EligibilityCredits {
  parentCredit: Readonly<Record<string, number>>;
  siblingCredit: Readonly<Record<string, number>>;
  cardQ: boolean;
}

type Env = Readonly<Record<string, string | undefined>>;

const isCredit = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= 1;

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const perGroup = (
  name: string,
  text: string | undefined,
  fallbackFor: (group: string) => number,
  warn: (message: string) => void,
): Record<string, number> => {
  const result: Record<string, number> = {};
  const parsed =
    text === undefined || text.trim() === '' ? undefined : parseJson(text);
  const present = text !== undefined && text.trim() !== '';
  if (present && parsed === undefined)
    warn(`${name} is not valid JSON; launch value used`);
  const isMap =
    parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
  for (const group of ELIGIBILITY_TREE_GROUPS) {
    const value = isMap ? (parsed as Record<string, unknown>)[group] : parsed;
    if (value === undefined) {
      result[group] = fallbackFor(group);
    } else if (isCredit(value)) {
      result[group] = value;
    } else {
      warn(`${name} has a bad value for ${group}; launch value used`);
      result[group] = fallbackFor(group);
    }
  }
  return result;
};

export function loadEligibilityCredits(
  env: Env,
  warn: (message: string) => void = (m) =>
    new Logger('EligibilityConfig').warn(m),
): EligibilityCredits {
  const parentCredit = perGroup(
    'ELIGIBILITY_PARENT_CREDIT',
    env.ELIGIBILITY_PARENT_CREDIT,
    launchParentCredit,
    warn,
  );
  const siblingCredit = perGroup(
    'ELIGIBILITY_SIBLING_CREDIT',
    env.ELIGIBILITY_SIBLING_CREDIT,
    launchSiblingCredit,
    warn,
  );
  for (const group of ELIGIBILITY_TREE_GROUPS) {
    if (siblingCredit[group] > parentCredit[group]) {
      warn(
        `ELIGIBILITY_SIBLING_CREDIT exceeds PARENT for ${group}; launch values used`,
      );
      parentCredit[group] = launchParentCredit(group);
      siblingCredit[group] = launchSiblingCredit(group);
    }
  }
  return {
    parentCredit,
    siblingCredit,
    cardQ: env.ELIGIBILITY_CARD_Q === 'on',
  };
}

export function loadEligibilityCutoffs(
  env: Env,
  warn: (message: string) => void = (m) =>
    new Logger('EligibilityConfig').warn(m),
): EligibilityCutoffs {
  const byCode: Record<string, number> = { ...HEAD_DEV_THRESHOLDS };
  const text = env.ELIGIBILITY_CUTOFFS;
  if (text === undefined || text.trim() === '') {
    return { fallback: FALLBACK_CUTOFF, byCode };
  }
  const parsed = parseJson(text);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    warn('ELIGIBILITY_CUTOFFS is not a JSON map; head dev thresholds used');
    return { fallback: FALLBACK_CUTOFF, byCode };
  }
  for (const [code, value] of Object.entries(parsed)) {
    if (!(code in HEAD_DEV_THRESHOLDS)) {
      warn(
        `ELIGIBILITY_CUTOFFS names ${code}, which has no head threshold; ignored`,
      );
    } else if (isCredit(value)) {
      byCode[code] = value;
    } else {
      warn(
        `ELIGIBILITY_CUTOFFS has a bad value for ${code}; head dev threshold used`,
      );
    }
  }
  return { fallback: FALLBACK_CUTOFF, byCode };
}
