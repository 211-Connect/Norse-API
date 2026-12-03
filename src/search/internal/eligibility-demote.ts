export interface EligibilityFields {
  elig_status?: string;
  elig_restrictions?: string[];
}

export interface EligibilityDemoteSettings {
  step: number;
  floor: number;
  groups: readonly string[];
}

export const ELIGIBILITY_SOURCE_FIELDS = [
  'elig_status',
  'elig_restrictions',
] as const;

/** Labels from Dagster (ADR 0042) that responses must never include. */
export const ELIGIBILITY_PRIVATE_FIELDS = [
  'elig_status',
  'elig_restrictions',
  'elig_specializes',
  'elig_version',
] as const;

const CHILD_MAX_BELOW = 18;
const OLDER_MIN = 50;
const AGE_ITEM = /^AGE:(\d*)-(\d*)$/;

const settingValueOf = (item: string): string | undefined => {
  if (/^E-VET(-\d+)?$/.test(item)) return 'E-VET';
  if (/^E-DIS-0[1-3]$/.test(item)) return 'E-DIS';
  if (item === 'E-DIS-05:hiv' || item === 'E-DIS-05:cancer') return item;
  if (item === 'E-ID-02') return item;
  const age = AGE_ITEM.exec(item);
  if (!age) return undefined;
  const min = age[1] === '' ? undefined : Number(age[1]);
  const max = age[2] === '' ? undefined : Number(age[2]);
  if (max !== undefined && max < CHILD_MAX_BELOW) return 'AGE-CHILD';
  if (min !== undefined && min >= OLDER_MIN) return 'AGE-OLDER';
  return undefined;
};

const itemMet = (
  item: string,
  named: ReadonlySet<string>,
  groups: ReadonlySet<string>,
): boolean => {
  const value = settingValueOf(item);
  if (value === undefined || !groups.has(value)) return true;
  return named.has(value);
};

const clauseUnmet = (
  clause: string,
  named: ReadonlySet<string>,
  groups: ReadonlySet<string>,
): number => {
  const items = clause
    .split('|')
    .map((i) => i.trim())
    .filter(Boolean);
  if (items.length === 0) return 0;
  return items.some((i) => itemMet(i, named, groups)) ? 0 : 1;
};

const demoteStrength = (
  fields: EligibilityFields | undefined,
  named: ReadonlySet<string>,
  settings: EligibilityDemoteSettings,
  groups: ReadonlySet<string>,
): number => {
  if (!fields || fields.elig_status !== 'labelled') return 0;
  if (!Array.isArray(fields.elig_restrictions)) return 0;
  const unmet = fields.elig_restrictions
    .filter((c): c is string => typeof c === 'string')
    .reduce((sum, clause) => sum + clauseUnmet(clause, named, groups), 0);
  return Math.min(1 - settings.floor, settings.step * unmet);
};

/**
 * The vote weight of each service that a restriction demotes: keptVote =
 * 1 - D * (1 - nameStrength). Only ids with weight under 1 are returned.
 */
export function eligibilityWeights(
  fieldsById: ReadonlyMap<string, EligibilityFields | undefined>,
  values: readonly string[],
  settings: EligibilityDemoteSettings,
  nameStrength: ReadonlyMap<string, number>,
): Map<string, number> {
  const named = new Set(values);
  const groups = new Set(settings.groups);
  const weights = new Map<string, number>();
  for (const [id, fields] of fieldsById) {
    const d = demoteStrength(fields, named, settings, groups);
    if (d <= 0) continue;
    const n = Math.min(1, Math.max(0, nameStrength.get(id) ?? 0));
    const weight = 1 - d * (1 - n);
    if (weight < 1) weights.set(id, weight);
  }
  return weights;
}
