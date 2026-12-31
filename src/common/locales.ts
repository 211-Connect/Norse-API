import { BadRequestException } from '@nestjs/common';
import { ParameterBadRequestException } from './errors/api-error';

type LanguageSupport = 'full' | 'search' | 'cms';

/**
 * The one list of languages, from the Norse CMS locale list. Codes are
 * lowercase. A script subtag joins with `-` here and with `_` in the index name.
 */
const LANGUAGES: Readonly<Record<string, LanguageSupport>> = {
  am: 'search',
  ar: 'search',
  de: 'search',
  en: 'full',
  es: 'full',
  fa: 'search',
  ff: 'search',
  fi: 'cms',
  fil: 'search',
  fj: 'search',
  fr: 'search',
  gu: 'search',
  haw: 'search',
  hi: 'search',
  hr: 'search',
  ht: 'search',
  ja: 'search',
  km: 'cms',
  ko: 'search',
  lo: 'cms',
  mww: 'cms',
  ne: 'search',
  om: 'search',
  or: 'cms',
  pl: 'search',
  prs: 'search',
  ps: 'search',
  pt: 'search',
  ru: 'search',
  rw: 'search',
  sm: 'search',
  so: 'search',
  sw: 'search',
  tl: 'search',
  uk: 'search',
  vi: 'search',
  yue: 'search',
  'zh-hans': 'search',
  'zh-hant': 'search',
};

export const PLATFORM_LANGUAGES: readonly string[] = Object.keys(LANGUAGES);

export const SUPPORTED_LANGUAGES: readonly string[] = PLATFORM_LANGUAGES.filter(
  (code) => LANGUAGES[code] !== 'cms',
);

const SUPPORTED_SET: ReadonlySet<string> = new Set(SUPPORTED_LANGUAGES);

export const isFullLanguage = (code: string): boolean =>
  LANGUAGES[code] === 'full';

export function reduceLanguageTag(header: string): string {
  const [base, second] = header
    .split(',')[0]
    .split(';')[0]
    .trim()
    .toLowerCase()
    .split(/[-_]/);
  return second?.length === 4 ? `${base}-${second}` : base;
}

/**
 * The one locale-matching rule (David, PR #364): try the full tag, then the
 * primary subtag. `zh-hans` tries `zh-hans`, then `zh`; `es-MX` tries `es-mx`,
 * then `es`. Case-insensitive; `-` and `_` both split. `lookup` returns the
 * value for a tag, or undefined for no match. Used by `isFullV2Locale`,
 * `localizeClarification` and `keywordEnabledForLocale`.
 */
export function matchLocale<T>(
  lang: string | undefined,
  lookup: (tag: string) => T | undefined,
): T | undefined {
  if (!lang) return undefined;
  const tag = lang.toLowerCase().replace(/_/g, '-');
  return lookup(tag) ?? lookup(tag.split(/[-_]/)[0]);
}

export const isSupportedLanguage = (code: string): boolean =>
  SUPPORTED_SET.has(code);

/**
 * Index suffix for an `accept-language` value, lenient (v1). It never checks the
 * list; an unknown code names an index that does not exist. A value that is not
 * a code at all (`*`, `_all`, empty) is a 400, never an index pattern.
 */
export function languageIndexSuffix(lang: string): string {
  const suffix = reduceLanguageTag(lang).replace('-', '_');

  // The suffix becomes part of an index name, where `*`, `?`, `,` and `_all`
  // are patterns: `accept-language: *` would search every language index.
  // Fail loudly rather than name a pattern (David, PR #279 review).
  if (!INDEX_SUFFIX.test(suffix)) {
    throw new BadRequestException(V1_ACCEPT_LANGUAGE_MESSAGE);
  }
  return suffix;
}

/** A language code as an index suffix: `en`, `haw`, `zh_hans`. */
const INDEX_SUFFIX = /^[a-z]{2,3}(_[a-z]{4})?$/;

export const V1_ACCEPT_LANGUAGE_MESSAGE =
  'accept-language must start with a language code such as en, es or zh-Hans';

export const V2_ACCEPT_LANGUAGE_MESSAGE =
  `locale must be exactly one supported code (${SUPPORTED_LANGUAGES.join(', ')}); ` +
  'region tags like en-US and weighted lists are not accepted';

/**
 * Strict (v2): the raw header must be exactly one supported code, compared
 * case-insensitively. Region tags, weighted lists, `*` and codes without an
 * index throw 400. Returns the lowercase code.
 */
export function parseExactLanguage(raw: string): string {
  const code = raw.trim().toLowerCase();
  if (!isSupportedLanguage(code)) {
    throw ParameterBadRequestException.naming(
      'locale',
      'unsupported_value',
      V2_ACCEPT_LANGUAGE_MESSAGE,
    );
  }
  return code;
}
