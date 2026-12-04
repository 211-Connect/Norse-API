import { Logger } from '@nestjs/common';
import { ELIGIBILITY_TREE_GROUPS } from 'src/search/internal/eligibility-codes';

export const LAUNCH_PARENT_CREDIT = 1;
export const LAUNCH_SIBLING_CREDIT = 1;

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
  fallback: number,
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
      result[group] = fallback;
    } else if (isCredit(value)) {
      result[group] = value;
    } else {
      warn(`${name} has a bad value for ${group}; launch value used`);
      result[group] = fallback;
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
    LAUNCH_PARENT_CREDIT,
    warn,
  );
  const siblingCredit = perGroup(
    'ELIGIBILITY_SIBLING_CREDIT',
    env.ELIGIBILITY_SIBLING_CREDIT,
    LAUNCH_SIBLING_CREDIT,
    warn,
  );
  for (const group of ELIGIBILITY_TREE_GROUPS) {
    if (siblingCredit[group] > parentCredit[group]) {
      warn(
        `ELIGIBILITY_SIBLING_CREDIT exceeds PARENT for ${group}; launch values used`,
      );
      parentCredit[group] = LAUNCH_PARENT_CREDIT;
      siblingCredit[group] = LAUNCH_SIBLING_CREDIT;
    }
  }
  return {
    parentCredit,
    siblingCredit,
    cardQ: env.ELIGIBILITY_CARD_Q === 'on',
  };
}
