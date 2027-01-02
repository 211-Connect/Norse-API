import {
  AgeBand,
  ageBandsNamedBy,
  childrenOf,
  siblingsOf,
  TreeCode,
  treeCodeOf,
} from './eligibility-codes';
import {
  CHILD_ONLY_MAX,
  OLDER_MIN,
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

const AGE_ITEM = /^AGE:(\d*)-(\d*)$/;

interface AgeRange {
  min: number;
  max: number;
}

const ageRangeOf = (code: string): AgeRange | undefined => {
  const age = AGE_ITEM.exec(code);
  if (!age) return undefined;
  return {
    min: age[1] === '' ? 0 : Number(age[1]),
    max: age[2] === '' ? Infinity : Number(age[2]),
  };
};

const overlaps = (range: AgeRange, band: AgeBand): boolean =>
  range.min <= (band.max ?? Infinity) && band.min <= range.max;

const isChildOnlyOrOlderOnly = ({ min, max }: AgeRange): boolean =>
  max <= CHILD_ONLY_MAX || min >= OLDER_MIN;

const ageUnmet = (range: AgeRange, named: ReadonlySet<string>): number => {
  const bands = ageBandsNamedBy(named);
  const met =
    bands.length > 0
      ? bands.some((band) => overlaps(range, band))
      : !isChildOnlyOrOlderOnly(range);
  return met ? 0 : 1;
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

const itemUnmet = (code: string, named: ReadonlySet<string>): number => {
  const ages = ageRangeOf(code);
  if (ages) return ageUnmet(ages, named);
  const entry = treeCodeOf(code);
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
