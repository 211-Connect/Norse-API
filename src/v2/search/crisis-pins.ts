import { CUTOFFS } from '../rules/config';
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

const NINE_EIGHT_EIGHT_OR_SELF_HARM = [
  /(?<!\d[-. ]?)988(?![-. ]?\d)/,
  /\bself[\s-]*harm(s|ed|ing)?\b/,
  /\b(hurt|hurting|harm|harming|cut|cutting|kill|killing) my ?self\b/,
  /\b(want|wants|wanted|wanting|wanna|ready) (to )?die\b/,
  /\b(end|ending) (it all|my life)\b|\b(take|taking) my own life\b/,
  /\bno reason to (live|be alive|go on living)\b|\bnothing to live for\b/,
  /\bbetter off dead\b|\bwish i (was|were) dead\b|\bsuicid\w*/,
  /\b(dont|do not) (want to|wanna) be (here|around) (any ?more|any longer)\b/,
  /\b(dont|do not) (want to|wanna) (be alive\b|live\b(?! (here|there|with|in|at|on|near)\b))/,
  /\b(quiero|quisiera|deseo|voy a|pienso en|ganas de) (hacerme dano|lastimarme|herirme|cortarme|matarme|morirme|morir|suicidarme)\b/,
  /\b(quiero|quisiera|deseo|voy a|pienso en|ganas de) (acabar|terminar) con (todo|mi vida)\b/,
  /\bme (quiero|voy a) (hacer dano|lastimar|herir|cortar|matar|morir|suicidar|quitar la vida)\b/,
  /\bme (estoy|he|he estado) (haciendo dano|lastimando|lastimado|cortando|cortado)\b/,
  /\bme hago dano\b|\bautolesion\w*|\bquitarme la vida\b/,
  /\bno (quiero|deseo) (seguir )?(vivir|viviendo)\b|\bno tengo ganas de (seguir )?vivir\b/,
  /\b(sin|no (tengo|hay|veo)( un| una| ningun| ninguna)?) (razon|razones|motivo|motivos) (para|de) (seguir )?(vivir|viviendo)\b/,
];

const WORDS_THAT_ADD_NO_OTHER_PERSON_OR_DANGER = new Set(
  [
    'i im ive am me my so really just keep been have want to feel feeling like',
    'about thoughts of thinking help need call now anymore',
    'yo ya quiero estoy siento pienso pensamientos en de voy a ayuda necesito',
  ]
    .join(' ')
    .split(' '),
);

export function plainText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\p{M}'‘’]/gu, '');
}

export function namesNineEightEightOrSelfHarm(text: string): boolean {
  const plain = plainText(text);
  return NINE_EIGHT_EIGHT_OR_SELF_HARM.some((pattern) => pattern.test(plain));
}

function isOnlyAboutSelfHarm(text: string): boolean {
  const rest = NINE_EIGHT_EIGHT_OR_SELF_HARM.reduce(
    (left, pattern) => left.replace(new RegExp(pattern, 'g'), ' '),
    plainText(text),
  );
  return (rest.match(/[\p{L}\p{N}]+/gu) ?? []).every((word) =>
    WORDS_THAT_ADD_NO_OTHER_PERSON_OR_DANGER.has(word),
  );
}

export type CrisisPins = {
  count: number;
  preferSelfHarm: boolean;
  lines?: true;
  nineEightEightFirst?: true;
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

export function rankingDvContext(signals: RulesSignals): boolean {
  return (
    signals.emergency?.dv_shelter === true ||
    (dvContext(signals) &&
      signals.needs.status === 'ok' &&
      scoreOf(signals.needs.scores, 'N-SAF') >= CUTOFFS.needs.ask)
  );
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
  pins.preferSelfHarm = !rankingDvContext(signals);
  const selfHarm = namesNineEightEightOrSelfHarm(ranking.text);
  const linesBeforeAbuse =
    selfHarm &&
    signals.emergency?.dv_shelter !== true &&
    isOnlyAboutSelfHarm(ranking.text);
  const dropCodes = crisisDropCodesFor(ranking.text);
  return {
    ...pins,
    ...(linesBeforeAbuse && { preferSelfHarm: true }),
    lines: true,
    ...(selfHarm && { nineEightEightFirst: true as const }),
    ...(dropCodes.length > 0 && { dropCodes }),
  };
}
