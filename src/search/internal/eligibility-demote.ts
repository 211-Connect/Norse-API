import {
  childrenOf,
  siblingsOf,
  TreeCode,
  treeCodeOf,
} from './eligibility-codes';
import { parseCardItem } from './eligibility-item';

export interface EligibilityFields {
  elig_status?: string;
  elig_restrictions?: string[];
}

export interface EligibilityDemoteSettings {
  step: number;
  floor: number;
  groups: readonly string[];
  parentCredit?: Readonly<Record<string, number>>;
  siblingCredit?: Readonly<Record<string, number>>;
  cardQ?: boolean;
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
  'elig_codes',
  'elig_specializes_weights',
  'elig_version',
] as const;

const CHILD_MAX_BELOW = 18;
const OLDER_MIN = 50;
const AGE_ITEM = /^AGE:(\d*)-(\d*)$/;
const LAUNCH_CREDIT = 1;

const ageValueOf = (code: string): string | undefined => {
  const age = AGE_ITEM.exec(code);
  if (!age) return undefined;
  const min = age[1] === '' ? undefined : Number(age[1]);
  const max = age[2] === '' ? undefined : Number(age[2]);
  if (max !== undefined && max < CHILD_MAX_BELOW) return 'AGE-CHILD';
  if (min !== undefined && min >= OLDER_MIN) return 'AGE-OLDER';
  return undefined;
};

const treeEntryOf = (code: string): TreeCode | undefined => {
  const ageValue = ageValueOf(code);
  return treeCodeOf(ageValue ?? code);
};

const cardIsMet = (entry: TreeCode, named: ReadonlySet<string>): boolean =>
  named.has(entry.code) ||
  childrenOf(entry.code).some((child) => named.has(child.code));

const partialMiss = (
  entry: TreeCode,
  named: ReadonlySet<string>,
  settings: EligibilityDemoteSettings,
): number => {
  if (entry.tier === 'tier1' || entry.parent === null) return 1;
  const parentCredit = settings.parentCredit?.[entry.group] ?? LAUNCH_CREDIT;
  const siblingCredit = settings.siblingCredit?.[entry.group] ?? LAUNCH_CREDIT;
  const parentNamed = named.has(entry.parent);
  const siblingNamed = siblingsOf(entry).some((s) => named.has(s.code));
  return Math.min(
    parentNamed ? 1 - parentCredit : 1,
    siblingNamed ? 1 - siblingCredit : 1,
  );
};

const itemUnmet = (
  raw: string,
  named: ReadonlySet<string>,
  settings: EligibilityDemoteSettings,
  groups: ReadonlySet<string>,
): number => {
  const { code, q } = parseCardItem(raw);
  const entry = treeEntryOf(code);
  if (!entry || !groups.has(entry.group)) return 0;
  if (cardIsMet(entry, named)) return 0;
  const weight = settings.cardQ ? q : 1;
  return partialMiss(entry, named, settings) * weight;
};

const clauseUnmet = (
  clause: string,
  named: ReadonlySet<string>,
  settings: EligibilityDemoteSettings,
  groups: ReadonlySet<string>,
): number => {
  const items = clause
    .split('|')
    .map((i) => i.trim())
    .filter(Boolean);
  if (items.length === 0) return 0;
  return Math.min(...items.map((i) => itemUnmet(i, named, settings, groups)));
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
    .reduce(
      (sum, clause) => sum + clauseUnmet(clause, named, settings, groups),
      0,
    );
  return Math.min(1 - settings.floor, settings.step * unmet);
};

/**
 * The vote weight of each service that a restriction demotes: keptVote =
 * 1 - D. Names are never read here: the name lists keep their full vote.
 * Only ids with weight under 1 are returned.
 */
export function eligibilityWeights(
  fieldsById: ReadonlyMap<string, EligibilityFields | undefined>,
  values: readonly string[],
  settings: EligibilityDemoteSettings,
): Map<string, number> {
  const named = new Set(values);
  const groups = new Set(settings.groups);
  const weights = new Map<string, number>();
  for (const [id, fields] of fieldsById) {
    const d = demoteStrength(fields, named, settings, groups);
    if (d <= 0) continue;
    const weight = 1 - d;
    if (weight < 1) weights.set(id, weight);
  }
  return weights;
}
