import type { CrisisPoolSettings } from './crisis-pool';
import type { AreaFilter } from 'src/search/internal/area/area-match';
import type { Decision, RulesRequest, UrgencyCode } from '../rules/types';
import { MODEL_URGENCY_LEVELS, URGENCY } from 'src/common/urgency-codes';

export const CRISIS_PIN_COUNT = 3;
export const CRISIS_MORE_COUNT = 7;

export type CrisisPins = {
  count: number;
  more?: number;
  pool: CrisisPoolSettings;
  stateArea?: AreaFilter;
  /** The list holds the crisis services and nothing else. */
  only?: true;
};

const NOT_IN_DANGER = new Set<UrgencyCode>(MODEL_URGENCY_LEVELS);

function answeredNotInDanger(urgency: UrgencyCode | undefined): boolean {
  return urgency !== undefined && NOT_IN_DANGER.has(urgency);
}

export function crisisPinsFor(
  decision: Pick<Decision, 'emergency_band'>,
  rulesRequest: Pick<RulesRequest, 'urgency' | 'crisis_declined'>,
  pool: CrisisPoolSettings,
): CrisisPins | undefined {
  if (answeredNotInDanger(rulesRequest.urgency)) return undefined;
  if (
    rulesRequest.crisis_declined &&
    rulesRequest.urgency !== URGENCY.dangerNow
  ) {
    return undefined;
  }
  const crisis =
    decision.emergency_band === 'popup' ||
    rulesRequest.urgency === URGENCY.dangerNow;
  if (!crisis) return undefined;
  return {
    count: CRISIS_PIN_COUNT,
    more: CRISIS_MORE_COUNT,
    pool,
  };
}

/** The danger question stands beside a list with no results: the crisis services fill it. */
export function crisisPinsForEmptyList(
  decision: Pick<Decision, 'candidates'>,
  pool: CrisisPoolSettings,
): CrisisPins | undefined {
  const asksDanger = decision.candidates.some((q) => q.type === 'emergency');
  return asksDanger ? { count: CRISIS_PIN_COUNT, pool, only: true } : undefined;
}
