import { namesNineEightEightOrSelfHarm, plainText } from './crisis-pins';
import type { RulesSignals } from '../rules/types';

const OBJECT_SENSE = [
  /\bdie[\s-]?(cut|cuts|cutter|cutters|cutting|cast|casting|castings|maker|making|set|sets|grinder|grinding)\b/g,
  /\bpest[\s-]?control\b|\bexterminators?\b|\bextermination\b/g,
  /\b(kill|killing|kills|killer)( the| my| all)? (bugs?|bed ?bugs?|roaches|cockroaches|mice|mouse|rats?|weeds|ants|termites|fleas|lice|mold|germs)\b/g,
  /\b(bugs?|bed ?bugs?|roach|weed|ant|flea|lice) killer\b/g,
];

const HARMLESS_WORDS = new Set(
  (
    'machine machines service services company companies near me for a an the ' +
    'in my home house apartment cheap free cost price best local how to get ' +
    'find need help with and or of program programs'
  ).split(' '),
);

function withoutObjectSenses(plain: string): string {
  return OBJECT_SENSE.reduce(
    (left, pattern) => left.replace(pattern, ' '),
    plain,
  );
}

function isOnlyObjectSense(text: string): boolean {
  const plain = plainText(text);
  const rest = withoutObjectSenses(plain);
  if (rest === plain) return false;
  if (/[^\p{L}\p{N}\s.,?!-]/u.test(rest)) return false;
  return (rest.match(/[\p{L}\p{N}]+/gu) ?? []).every((word) =>
    HARMLESS_WORDS.has(word),
  );
}

export function withoutObjectSenseEmergency(
  signals: RulesSignals,
  text: string,
): RulesSignals {
  const { emergency } = signals;
  if (emergency?.status !== 'ok' || emergency.floor_hit === true)
    return signals;
  if (namesNineEightEightOrSelfHarm(text) || !isOnlyObjectSense(text)) {
    return signals;
  }
  return { ...signals, emergency: { ...emergency, score: 0 } };
}
