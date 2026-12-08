import { CUTOFFS } from '../rules/config';

export const eligibilityCutoffParts = (): [number, [string, number][]] => {
  const { fallback, byCode } = CUTOFFS.eligibility;
  const entries = Object.entries(byCode).sort(([a], [b]) => a.localeCompare(b));
  return [fallback, entries];
};
