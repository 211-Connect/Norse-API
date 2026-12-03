import type { SearchConfigCache } from 'src/cms-config/types/search-config-cache';

export const CRISIS_P_FIELD = 'crisis_p';
export const DEFAULT_CRISIS_CUTOFF = 0.2;
export const DEFAULT_CRISIS_POOL_GRADE = 0;

export type CrisisPoolSettings = { cutoff: number; grade: number };

export type PoolHit = { id: string; fused: number; crisisP: unknown };

const TIE_EPSILON = 1e-12;

const settingIn = (
  value: unknown,
  max: number,
  fallback: number,
  field: string,
  warn: (msg: string) => void,
): number => {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value >= 0 && value <= max) return value;
  }
  warn(`${field} ignored: expected a number from 0 to ${max}`);
  return fallback;
};

export function crisisPoolSettingsOf(
  config: SearchConfigCache | null | undefined,
  warn: (msg: string) => void,
): CrisisPoolSettings {
  return {
    cutoff: settingIn(
      config?.crisis_cutoff,
      1,
      DEFAULT_CRISIS_CUTOFF,
      'crisis_cutoff',
      warn,
    ),
    grade: settingIn(
      config?.crisis_pool_grade,
      4,
      DEFAULT_CRISIS_POOL_GRADE,
      'crisis_pool_grade',
      warn,
    ),
  };
}

const isProbability = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= 1;

export function gradePool(hits: PoolHit[], grade: number): string[] {
  return hits
    .flatMap((hit, position) =>
      isProbability(hit.crisisP)
        ? [
            {
              id: hit.id,
              position,
              score: hit.fused * hit.crisisP ** grade,
            },
          ]
        : [],
    )
    .sort((a, b) =>
      Math.abs(a.score - b.score) > TIE_EPSILON
        ? b.score - a.score
        : a.position - b.position,
    )
    .map((hit) => hit.id);
}
