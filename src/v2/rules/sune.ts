import { SUNE_TIER1, SUNE_TIER2 } from './sune-v1-needs';

/** Internal code: "need not yet known". Never an option, never accepted in `needs` (ISS-2499). */
export const NX = 'N-X';

export const TIER1_CODES: readonly string[] = SUNE_TIER1.map((e) => e.code);
export const TIER2_CODES: readonly string[] = SUNE_TIER2.map((e) => e.code);
const TIER1_SET = new Set(TIER1_CODES);
const TIER2_SET = new Set(TIER2_CODES);
const PARENT = new Map<string, string>();
for (const e of SUNE_TIER2) PARENT.set(e.code, e.tier1);

export const isTier1 = (code: string): boolean => TIER1_SET.has(code);
export const isTier2 = (code: string): boolean => TIER2_SET.has(code);
export const isKnownCode = (code: string): boolean =>
  isTier1(code) || isTier2(code) || code === NX;
export const tier1Of = (code: string): string | null =>
  isTier1(code) ? code : (PARENT.get(code) ?? null);
/** The codes plus the Tier 1 parent of each Tier 2 code, picks first, no duplicates. */
export const withParents = (codes: readonly string[]): string[] => {
  const out = new Set(codes);
  for (const c of codes) {
    const parent = isTier2(c) ? tier1Of(c) : null;
    if (parent) out.add(parent);
  }
  return [...out];
};
export const childrenOf = (tier1: string): string[] =>
  TIER2_CODES.filter((c) => PARENT.get(c) === tier1);
/** A question's need options, without N-X. */
export const needOptions = <T extends { value: string }>(
  options: readonly T[],
): T[] => options.filter((o) => o.value !== NX);
