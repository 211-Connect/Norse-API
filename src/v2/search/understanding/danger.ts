import type {
  EmergencyBand,
  EmergencySignal,
  RulesRequest,
} from '../../rules/types';
import type { TownOutcome } from './typed-text';
import { URGENCY } from 'src/common/urgency-codes';

/** A spelling correction never lowers the danger the typed text showed. */
export function moreUrgent(
  typed: EmergencySignal | null,
  corrected: EmergencySignal | null,
): EmergencySignal | null {
  if (typed?.status !== 'ok') return corrected;
  const rank = (s: EmergencySignal | null) =>
    s?.status === 'ok' ? (s.floor_hit ? 1 : 0) * 2 + (s.score ?? 0) : -1;
  return rank(typed) > rank(corrected) ? typed : corrected;
}

/** A place alone has no word or symbol (such as an SOS emoji) that can show danger, so the model's guess from its digits or name does not count; a crisis keyword still does. */
export function withoutPlaceGuess(
  emergency: EmergencySignal | null,
): EmergencySignal | null {
  return emergency?.status === 'ok' && emergency.floor_hit === false
    ? { ...emergency, score: 0 }
    : emergency;
}

function offerInstead(resolution: TownOutcome): TownOutcome {
  if (resolution.kind !== 'apply') return resolution;
  const { region, matched_text, offers = [] } = resolution;
  return {
    kind: 'offer',
    reason: 'weak_match',
    options: [...offers, { region, matched_text }],
  };
}

export function safeForEmergency(
  resolution: TownOutcome,
  band: EmergencyBand | undefined,
  rulesRequest: Pick<RulesRequest, 'urgency'>,
): TownOutcome {
  const emergency =
    band === 'popup' ||
    band === 'unknown' ||
    rulesRequest.urgency === URGENCY.dangerNow;
  return emergency ? offerInstead(resolution) : resolution;
}
