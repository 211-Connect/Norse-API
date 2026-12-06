import { SearchClassificationResponse } from 'src/ml-broker/ml-broker-http.service';
import { CUTOFFS } from '../rules/config';

export type EligibilityUnknownCause =
  'error' | 'missing' | 'malformed' | 'failed' | 'ai_off' | 'no_text';

export type EligibilitySignal =
  | { status: 'ok'; codes: string[] }
  | { status: 'unknown'; cause: EligibilityUnknownCause };

interface CodeScore {
  code: string;
  tier: 'tier1' | 'tier2';
  score: number;
}

const unknown = (cause: EligibilityUnknownCause): EligibilitySignal => ({
  status: 'unknown',
  cause,
});

const isScore = (value: unknown): value is CodeScore => {
  if (value === null || typeof value !== 'object') return false;
  const { code, tier, score } = value as Record<string, unknown>;
  return (
    typeof code === 'string' &&
    (tier === 'tier1' || tier === 'tier2') &&
    typeof score === 'number' &&
    Number.isFinite(score) &&
    score >= 0 &&
    score <= 1
  );
};

const cutoffOf = (code: string): number =>
  CUTOFFS.eligibility.byCode[code] ?? CUTOFFS.eligibility.fallback;

const isNamed = (item: CodeScore): boolean => item.score >= cutoffOf(item.code);

/** The eligibility codes ml-broker named for the query; anything off is unknown. */
export function eligibilityOf(
  body: SearchClassificationResponse,
): EligibilitySignal {
  const field: unknown = body.eligibility;
  if (field === undefined || field === null) return unknown('missing');
  if (typeof field !== 'object') return unknown('malformed');
  const { status, scores } = field as { status?: unknown; scores?: unknown };
  if (status === 'error') return unknown('error');
  if (status === 'skipped') return unknown('ai_off');
  if (status !== 'ok' || !Array.isArray(scores) || !scores.every(isScore)) {
    return unknown('malformed');
  }
  return {
    status: 'ok',
    codes: [...new Set(scores.filter(isNamed).map((t) => t.code))],
  };
}
