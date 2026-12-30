import { functionWordsFor } from './function-words';
import { queryWords } from './query-words';

export { queryWords };

export const MAX_RARITY_WORDS = 12;

export const WORD_RARITY_FIELDS = [
  'name',
  'description',
  'service.name',
  'service.description',
  'organization.name',
];

export function contentWords(q: string, lang: string): string[] {
  const words = queryWords(q);
  const functionWords = functionWordsFor(lang);
  const kept = functionWords
    ? words.filter((w) => !functionWords.has(w))
    : words;
  return kept.slice(0, MAX_RARITY_WORDS);
}

export function idf(totalDocs: number, docFreq: number): number {
  return Math.log(1 + (totalDocs - docFreq + 0.5) / (docFreq + 0.5));
}

export const MIN_JOIN_LENGTH = 5;
export const MAX_JOINS = 20;

/**
 * Every span of 2 or 3 adjacent query words (function words included), run
 * together. "food bank near me" gives "foodbank", "foodbanknear", "banknear",
 * "nearme", and so on. Deduped, joins under 5 characters dropped, at most 20.
 */
export function adjacentJoins(q: string): { join: string; words: string[] }[] {
  const words = queryWords(q);
  const out: { join: string; words: string[] }[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    for (const len of [2, 3]) {
      if (i + len > words.length) continue;
      const span = words.slice(i, i + len);
      const join = span.join('');
      if (join.length < MIN_JOIN_LENGTH || seen.has(join)) continue;
      seen.add(join);
      out.push({ join, words: span });
      if (out.length >= MAX_JOINS) return out;
    }
  }
  return out;
}

export const MIN_SPLIT_WORD = 6;
export const MIN_SPLIT_PART = 3;

/** Every way to cut one word into two parts of 3+ characters ("foodbank" -> "food bank"). */
export function splitCandidates(word: string): string[] {
  if (word.length < MIN_SPLIT_WORD || /\d/.test(word)) return [];
  const out: string[] = [];
  for (let i = MIN_SPLIT_PART; i <= word.length - MIN_SPLIT_PART; i++) {
    out.push(`${word.slice(0, i)} ${word.slice(i)}`);
  }
  return out;
}

export const SPELL_FIELDS = ['name.clean', 'organization.name.clean'];
export const SPELL_OWN_NAME_FIELDS = [
  'organization.name',
  'organization.alternate_name',
];
export const SPELL_COUNT_INDEX =
  'hybrid_search_resources_en,hybrid_search_resources_es';
export const SPELL_MIN_WORD = 5;
export const SPELL_MIN_FREQ = 20;
export const SPELL_TENANT_RATIO = 10;
const SPELL_INDEX_RATIO = 100;

const KEY_ROWS = [
  { keys: 'qwertyuiop', indent: 0 },
  { keys: 'asdfghjkl', indent: 0.25 },
  { keys: 'zxcvbnm', indent: 0.75 },
];
const KEY_PLACES = new Map(
  KEY_ROWS.flatMap(({ keys, indent }, row) =>
    [...keys].map((key, i) => [key, { x: i + indent, row }] as const),
  ),
);

function areNeighbourKeys(a: string, b: string): boolean {
  const p = KEY_PLACES.get(a);
  const q = KEY_PLACES.get(b);
  return !!p && !!q && Math.abs(p.x - q.x) <= 1 && Math.abs(p.row - q.row) <= 1;
}

/**
 * True for the mistakes a hand makes within one edit: a letter left out or
 * added, two letters swapped, or a neighbouring key. Another letter from
 * across the keyboard makes another word.
 */
export function isKeySlip(typed: string, meant: string): boolean {
  if (typed.length !== meant.length) return true;
  const [i, j, more] = [...typed]
    .map((_, at) => at)
    .filter((at) => typed[at] !== meant[at]);
  if (j === undefined) return areNeighbourKeys(typed[i], meant[i]);
  return (
    more === undefined &&
    j === i + 1 &&
    typed[i] === meant[j] &&
    typed[j] === meant[i]
  );
}

export function isSpellCandidate(word: string, lang: string): boolean {
  return lang === 'en' && word.length >= SPELL_MIN_WORD && !/\d/.test(word);
}

export function pickCorrection(args: {
  word: string;
  tenantDocs: number;
  indexDocs: number;
  options: { text: string; freq: number }[];
  lang: string;
}): string | null {
  const { word, tenantDocs, indexDocs, options, lang } = args;
  const minFreq = Math.max(
    SPELL_MIN_FREQ,
    SPELL_TENANT_RATIO * tenantDocs,
    SPELL_INDEX_RATIO * indexDocs,
  );
  const functionWords = functionWordsFor(lang);
  const best = options
    .filter((o) => o.freq >= minFreq && !functionWords?.has(o.text))
    .sort((a, b) => b.freq - a.freq)[0];
  return best && !best.text.startsWith(word) && isKeySlip(word, best.text)
    ? best.text
    : null;
}

const SPELL_WORDS = /[\p{L}\p{M}]+/gu;

export function applyCorrections(
  text: string,
  corrections: Record<string, string>,
): string {
  return text.replace(SPELL_WORDS, (word) => {
    return corrections[word.toLowerCase()] ?? word;
  });
}

export type ChangedWord = [position: number, word: string];

export function withChangedWords(
  text: string,
  changes: readonly ChangedWord[],
): string {
  const words = new Map(changes);
  let position = 0;
  return text.replace(SPELL_WORDS, (word) => words.get(position++) ?? word);
}

/** Undefined when single words cannot turn `text` into `corrected`. */
export function changedWords(
  text: string,
  corrected: string,
): ChangedWord[] | undefined {
  const before = text.match(SPELL_WORDS) ?? [];
  const changes = (corrected.match(SPELL_WORDS) ?? []).flatMap(
    (word, i): ChangedWord[] => (word === before[i] ? [] : [[i, word]]),
  );
  return withChangedWords(text, changes) === corrected ? changes : undefined;
}
