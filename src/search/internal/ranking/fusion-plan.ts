import { isUnder, type JudgeTops } from 'src/v2/rules/weak-match';

/** How much each judge counts, and if the list is cut. */
export type FusionPlan = {
  textWeight: number;
  /** The need list's fusion weight; default: the pick-aware weight of the need scores. */
  needWeight?: number;
  /** The name-lift list's fusion weight; default: RRF_SERVICE_NAME_LIST_WEIGHT x textWeight. */
  nameLiftWeight?: number;
  /** Equal need scores take equal ranks in the need list. */
  tieAwareNeeds?: boolean;
  cut: 'always' | 'never';
};

/** The plan of a search, and the plan it changes to when its text is weak. */
export type Fusion = {
  plan: FusionPlan;
  weak?: { under: JudgeTops; plan: FusionPlan };
};

export const TEXT_ONLY: Fusion = { plan: { textWeight: 1, cut: 'always' } };

export const planUnder = (
  { plan, weak }: Fusion,
  judges: JudgeTops | undefined,
): FusionPlan => (weak && isUnder(judges, weak.under) ? weak.plan : plan);
