import { URGENCY } from 'src/common/urgency-codes';
/**
 * Lucas 2026-12-09 (T4 rule, 18:43 answer): broaden options start with Mental
 * Health, then Safety, then Substance Use, in that order. He named the three
 * areas, so no data rule picks them. A group is a code prefix.
 */
const CRISIS_FIRST: readonly string[] = [
  'N-MHS-01',
  'N-MHS-02',
  'N-SAF-',
  'N-MHS-03',
];

const CRISIS_AREAS: readonly string[] = ['N-MHS', 'N-SAF'];

export const crisisRank = (code: string): number => {
  const area = CRISIS_AREAS.indexOf(code);
  if (area !== -1) return area;
  const i = CRISIS_FIRST.findIndex((p) => code.startsWith(p));
  return i === -1 ? CRISIS_FIRST.length : i;
};

/**
 * Needs that also set the urgency of the search when picked ("A Place to Sleep
 * Tonight" means help today: U-1, Lucas 2026-12-07).
 */
export const NEED_URGENCY: Readonly<Record<string, typeof URGENCY.today>> = {
  'N-HOU-01': URGENCY.today,
};
