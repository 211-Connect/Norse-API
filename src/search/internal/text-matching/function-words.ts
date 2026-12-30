import { queryWords } from './query-words';
import {
  SNOWBALL_ENGLISH_STOP_WORDS,
  SNOWBALL_SPANISH_STOP_WORDS,
  LANGUAGES,
} from './words';

export { SNOWBALL_ENGLISH_STOP_WORDS, SNOWBALL_SPANISH_STOP_WORDS };

/**
 * Function words by language code (ISS-2739). A query word in this set is not
 * weighted by rarity: document counts alone call "my" rare, because service
 * text is written in the third person. Only `en` and `es`.
 */

const buildSet = (
  ...lists: readonly (readonly string[])[]
): ReadonlySet<string> =>
  new Set(lists.flatMap((list) => list.flatMap((w) => queryWords(w))));

export const FUNCTION_WORDS: Record<
  string,
  ReadonlySet<string>
> = Object.fromEntries(
  Object.entries(LANGUAGES).map(([code, words]) => [
    code,
    buildSet(words.stopWords, words.extraStopWords),
  ]),
);

/**
 * The function words for a language code. Region forms use the primary
 * subtag (`en-US`, `en_GB` give the English set). `undefined` = no list.
 */
export function functionWordsFor(
  lang: string,
): ReadonlySet<string> | undefined {
  const primary = lang.toLowerCase().split(/[-_]/)[0];
  return Object.prototype.hasOwnProperty.call(FUNCTION_WORDS, primary)
    ? FUNCTION_WORDS[primary]
    : undefined;
}
