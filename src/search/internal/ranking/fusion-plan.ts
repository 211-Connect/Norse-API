import {
  areOnlyWordsSure,
  isWeakMatch,
  type JudgeTops,
} from 'src/v2/rules/weak-match';

/** How much each judge counts, and if the list is cut. */
export type FusionPlan = {
  textWeight: number;
  /** The fusion weight of the vector and taxonomy lists; default: textWeight. */
  meaningWeight?: number;
  /** The need list's fusion weight; default: the pick-aware weight of the need scores. */
  needWeight?: number;
  /** The name-lift list's fusion weight; default: RRF_SERVICE_NAME_LIST_WEIGHT x textWeight. */
  nameLiftWeight?: number;
  /** Equal need scores take equal ranks in the need list. */
  tieAwareNeeds?: boolean;
  cut: 'always' | 'never';
};

type PlanUnder = { under: JudgeTops; plan: FusionPlan };

/** The plan of a search, and the plans it changes to when its text is weak or only its words are sure. */
export type Fusion = {
  plan: FusionPlan;
  weak?: PlanUnder;
  wordsOnly?: PlanUnder;
};

export const TEXT_ONLY: Fusion = { plan: { textWeight: 1, cut: 'always' } };

export function planUnder(
  { plan, weak, wordsOnly }: Fusion,
  judges: JudgeTops | undefined,
): FusionPlan {
  if (weak && isWeakMatch(judges, weak.under)) return weak.plan;
  if (wordsOnly && areOnlyWordsSure(judges, wordsOnly.under)) {
    return wordsOnly.plan;
  }
  return plan;
}
