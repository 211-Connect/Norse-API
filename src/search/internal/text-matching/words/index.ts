import { en } from './en';
import { es } from './es';
import type { LanguageWords } from './language-words';

export { SNOWBALL_ENGLISH_STOP_WORDS } from './en';
export { SNOWBALL_SPANISH_STOP_WORDS } from './es';

export const LANGUAGES: Readonly<Record<string, LanguageWords>> = { en, es };

/** One named set of one language; `undefined` = no list for the language. */
export function wordsOf(
  language: string,
  set: keyof LanguageWords,
): ReadonlySet<string> | undefined {
  const code = language.toLowerCase();
  return Object.prototype.hasOwnProperty.call(LANGUAGES, code)
    ? new Set(LANGUAGES[code][set])
    : undefined;
}

/** One named set of all languages together, for text that can mix them. */
export function wordsOfEveryLanguage(
  set: keyof LanguageWords,
): ReadonlySet<string> {
  return new Set(Object.values(LANGUAGES).flatMap((words) => words[set]));
}
