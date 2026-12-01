import { scoreOf } from '../rules/scores';
import type { Decision, RulesRequest, RulesSignals } from '../rules/types';

const CRISIS_PIN_COUNT = 3;

export const CRISIS_LINE_CODES = ['RP-1500.1400-500', 'RP-1500.1400-800'];

export type CrisisDropGroup = { codes: string[]; words: string[] };

export const CRISIS_DROP_GROUPS: CrisisDropGroup[] = [
  {
    codes: ['LT-3000'],
    words: ['hospice', 'palliative', 'end of life'],
  },
  {
    codes: ['RP-1500.1400-700', 'RP-1400.8000-750', 'RR-5150.5000-700'],
    words: ['runaway', 'run away', 'ran away'],
  },
  {
    codes: [
      'PH-6200.1800',
      'FT-2700.0500',
      'TD-1600.3100-175',
      'DF-7000.1700-300',
      'PB-5000.1000',
      'PB-0900',
    ],
    words: [
      'funeral',
      'burial',
      'cremation',
      'death certificate',
      'advance directive',
      'living will',
      'power of attorney',
    ],
  },
  {
    codes: ['TE-8920', 'BV-8900.1700-860', 'DD-1500.9535'],
    words: [
      'trash pickup',
      'garbage pickup',
      'trash collection',
      'garbage collection',
      'waste disposal',
      'recycling',
      'recycle',
      'transfer station',
    ],
  },
];

export type CrisisPins = {
  count: number;
  preferSelfHarm: boolean;
  lines?: true;
  dropCodes?: string[];
};

export function crisisDropCodesFor(text: string): string[] {
  const lower = text.toLowerCase();
  return CRISIS_DROP_GROUPS.filter(
    (group) =>
      !group.words.some((word) => new RegExp(`\\b${word}\\b`).test(lower)),
  ).flatMap((group) => group.codes);
}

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
  ranking?: { text: string },
): CrisisPins | undefined {
  const crisis =
    decision.emergency_band === 'popup' || rulesRequest.urgency === 'U-0';
  if (!crisis) return undefined;
  const pins: CrisisPins = {
    count: CRISIS_PIN_COUNT,
    preferSelfHarm: !dvContext(signals),
  };
  if (!ranking) return pins;
  const dropCodes = crisisDropCodesFor(ranking.text);
  return {
    ...pins,
    lines: true,
    ...(dropCodes.length > 0 && { dropCodes }),
  };
}
