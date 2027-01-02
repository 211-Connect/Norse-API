export const CRISIS_P_FIELD = 'crisis_p';
export const CRISIS_FALLBACK_TAXONOMY_CODES = ['RP-1500'];
export const isCrisisPick = (codes: readonly string[]) =>
  codes.some((code) =>
    CRISIS_FALLBACK_TAXONOMY_CODES.some((root) =>
      code.toUpperCase().startsWith(root),
    ),
  );
export type CrisisPoolSettings = { cutoff: number; grade: number };

export const CRISIS_POOL: CrisisPoolSettings = { cutoff: 0.3, grade: 0.15 };

export type PoolHit = { id: string; fused: number; crisisP: unknown };

const TIE_EPSILON = 1e-12;

const isProbability = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= 1;

const MISSING_CRISIS_P = 1;

const crisisPOf = (value: unknown): number | undefined => {
  if (value === undefined || value === null) return MISSING_CRISIS_P;
  return isProbability(value) ? value : undefined;
};

export function gradePool(hits: PoolHit[], grade: number): string[] {
  return hits
    .flatMap((hit, position) => {
      const crisisP = crisisPOf(hit.crisisP);
      return crisisP === undefined
        ? []
        : [{ id: hit.id, position, score: hit.fused * crisisP ** grade }];
    })
    .sort((a, b) =>
      Math.abs(a.score - b.score) > TIE_EPSILON
        ? b.score - a.score
        : a.position - b.position,
    )
    .map((hit) => hit.id);
}
