import { scoreOf } from '../rules/scores';
import type { Decision, RulesRequest, RulesSignals } from '../rules/types';

const CRISIS_PIN_COUNT = 3;

export type CrisisPins = { count: number; preferSelfHarm: boolean };

export function dvContext(signals: RulesSignals): boolean {
  if (signals.emergency?.dv_shelter === true) return true;
  if (signals.needs.status !== 'ok') return false;
  const scores = signals.needs.scores;
  return scoreOf(scores, 'N-SAF') > scoreOf(scores, 'N-MHS');
}

export function crisisPinsFor(
  decision: Pick<Decision, 'emergency_band'>,
  rulesRequest: Pick<RulesRequest, 'urgency'>,
  signals: RulesSignals,
  onlyOnKeywordHit = false,
): CrisisPins | undefined {
  if (onlyOnKeywordHit && signals.emergency?.floor_hit !== true) {
    return undefined;
  }
  const crisis =
    decision.emergency_band === 'popup' || rulesRequest.urgency === 'U-0';
  if (!crisis) return undefined;
  return { count: CRISIS_PIN_COUNT, preferSelfHarm: !dvContext(signals) };
}
