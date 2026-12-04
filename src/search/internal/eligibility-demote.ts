import {
  childrenOf,
  siblingsOf,
  TreeCode,
  treeCodeOf,
} from './eligibility-codes';
import {
  PARENT_CREDIT,
  SIBLING_CREDIT,
} from 'src/v2/rules/eligibility-settings';

export interface EligibilityFields {
  elig_status?: string;
  elig_restrictions?: string[];
}

export interface EligibilityDemoteSettings {
  step: number;
  floor: number;
}

export const ELIGIBILITY_SOURCE_FIELDS = [
  'elig_status',
  'elig_restrictions',
] as const;

const CHILD_MAX_BELOW = 18;
const OLDER_MIN = 50;
const AGE_ITEM = /^AGE:(\d*)-(\d*)$/;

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

const partialMiss = (entry: TreeCode, named: ReadonlySet<string>): number => {
  if (entry.tier === 'tier1' || entry.parent === null) return 1;
  const childNamed = childrenOf(entry.parent).some((c) => named.has(c.code));
  const parentNamed = named.has(entry.parent) && !childNamed;
  const siblingNamed = siblingsOf(entry).some((s) => named.has(s.code));
  return Math.min(
    parentNamed ? 1 - PARENT_CREDIT : 1,
    siblingNamed ? 1 - SIBLING_CREDIT : 1,
  );
};

const codeOfItem = (raw: string): string => raw.split('@')[0];

const itemUnmet = (raw: string, named: ReadonlySet<string>): number => {
  const code = codeOfItem(raw);
  const entry = treeEntryOf(code);
  if (!entry) return 0;
  if (cardIsMet(entry, named)) return 0;
  return partialMiss(entry, named);
};

const itemsOf = (clause: string): string[] =>
  clause
    .split('|')
    .map((i) => i.trim())
    .filter(Boolean);

const clauseKey = (clause: string): string =>
  [...new Set(itemsOf(clause))].sort().join('|');

const clauseUnmet = (clause: string, named: ReadonlySet<string>): number => {
  const items = itemsOf(clause);
  if (items.length === 0) return 0;
  return Math.min(...items.map((i) => itemUnmet(i, named)));
};

const demoteStrength = (
  fields: EligibilityFields | undefined,
  named: ReadonlySet<string>,
  settings: EligibilityDemoteSettings,
): number => {
  if (!fields || fields.elig_status !== 'labelled') return 0;
  if (!Array.isArray(fields.elig_restrictions)) return 0;
  const distinct = new Map<string, string>();
  for (const clause of fields.elig_restrictions) {
    if (typeof clause === 'string') distinct.set(clauseKey(clause), clause);
  }
  const unmet = [...distinct.values()].reduce(
    (sum, clause) => sum + clauseUnmet(clause, named),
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
  const weights = new Map<string, number>();
  for (const [id, fields] of fieldsById) {
    const d = demoteStrength(fields, named, settings);
    if (d <= 0) continue;
    const weight = 1 - d;
    if (weight < 1) weights.set(id, weight);
  }
  return weights;
}
