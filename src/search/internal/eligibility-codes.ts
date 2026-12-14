import tree from './eligibility-tree.json';

// eligibility-tree.json has 3 copies: dagster lib/enrichments (source: vocab.csv, exported by vocab.py export_tree),
// ml-broker src/tasks/search_classification/eligibility_tree.py, and this repo. A tree change must be copied to all three.

export interface TreeCode {
  code: string;
  tier: 'tier1' | 'tier2';
  parent: string | null;
  group: string;
}

const codes: TreeCode[] = [
  ...tree.codes,
  ...tree.age_bands.map((band) => ({ ...band, parent: null })),
] as TreeCode[];

const byCode = new Map<string, TreeCode>(codes.map((c) => [c.code, c]));

export const treeCodeOf = (code: string): TreeCode | undefined =>
  byCode.get(code);

export const childrenOf = (code: string): TreeCode[] =>
  codes.filter((c) => c.parent === code);

export const siblingsOf = (entry: TreeCode): TreeCode[] =>
  entry.parent === null
    ? []
    : childrenOf(entry.parent).filter(
        (c) => c.code !== entry.code && c.group === entry.group,
      );
