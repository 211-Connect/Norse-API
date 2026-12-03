import { SearchClassificationResponse } from 'src/ml-broker/ml-broker-http.service';

export const ELIGIBILITY_GROUPS = [
  'VET',
  'CHILD',
  'OLDER',
  'HIV',
  'CANCER',
  'TRIBAL',
  'DIS',
] as const;

export type EligibilityGroup = (typeof ELIGIBILITY_GROUPS)[number];

export type EligibilityUnknownCause =
  'error' | 'missing' | 'malformed' | 'failed' | 'ai_off';

export type EligibilitySignal =
  | { status: 'ok'; groups: EligibilityGroup[] }
  | { status: 'unknown'; cause: EligibilityUnknownCause };

const unknown = (cause: EligibilityUnknownCause): EligibilitySignal => ({
  status: 'unknown',
  cause,
});

const isGroup = (value: unknown): value is EligibilityGroup =>
  (ELIGIBILITY_GROUPS as readonly unknown[]).includes(value);

/** The eligibility groups ml-broker named for the query; anything off is unknown. */
export function eligibilityOf(
  body: SearchClassificationResponse,
): EligibilitySignal {
  const field: unknown = body.eligibility;
  if (field === undefined || field === null) return unknown('missing');
  if (typeof field !== 'object') return unknown('malformed');
  const { status, groups } = field as { status?: unknown; groups?: unknown };
  if (status === 'error') return unknown('error');
  if (status !== 'ok' || !Array.isArray(groups) || !groups.every(isGroup)) {
    return unknown('malformed');
  }
  return { status: 'ok', groups: [...new Set(groups)] };
}
