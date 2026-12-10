import { scoreOf } from '../rules/scores';
import type { CrisisPoolSettings } from './crisis-pool';
import type {
  Decision,
  RulesRequest,
  RulesSignals,
  UrgencyCode,
} from '../rules/types';

export const CRISIS_PIN_COUNT = 3;
export const CRISIS_MORE_COUNT = 7;

export type CrisisPins = {
  count: number;
  more?: number;
  preferSelfHarm: boolean;
  pool: CrisisPoolSettings;
};

export function dvContext(signals: RulesSignals): boolean {
  if (signals.emergency?.dv_shelter === true) return true;
  if (signals.needs.status !== 'ok') return false;
  const scores = signals.needs.scores;
  return scoreOf(scores, 'N-SAF') > scoreOf(scores, 'N-MHS');
}

const NOT_IN_DANGER = new Set<UrgencyCode>(['U-1', 'U-2', 'U-3', 'U-4']);

function answeredNotInDanger(urgency: UrgencyCode | undefined): boolean {
  return urgency !== undefined && NOT_IN_DANGER.has(urgency);
}

export function crisisPinsFor(
  decision: Pick<Decision, 'emergency_band'>,
  rulesRequest: Pick<RulesRequest, 'urgency' | 'crisis_declined'>,
  signals: RulesSignals,
  pool: CrisisPoolSettings,
): CrisisPins | undefined {
  if (answeredNotInDanger(rulesRequest.urgency)) return undefined;
  if (rulesRequest.crisis_declined && rulesRequest.urgency !== 'U-0') {
    return undefined;
  }
  const crisis =
    decision.emergency_band === 'popup' || rulesRequest.urgency === 'U-0';
  if (!crisis) return undefined;
  return {
    count: CRISIS_PIN_COUNT,
    more: CRISIS_MORE_COUNT,
    preferSelfHarm: !dvContext(signals),
    pool,
  };
}
