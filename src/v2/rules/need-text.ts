import { matchLocale } from '../../common/locales';
import { SUNE_TIER1, SUNE_TIER2, type SuneEntry } from './sune-v1-needs';

/** The words a need shows: the short name on the button and the spoken description under it (ADR 0039 Decision 31). */
export interface NeedText {
  display: string;
  description: string;
}

export interface NeedTextContext {
  locale?: string;
}

/** What tells one need from another: for `GET /v2/needs`. */
export interface NeedExplanation {
  formal_name?: string;
  definition?: string;
  tell_apart?: string;
}

const ENTRIES = new Map<string, SuneEntry>(
  [...SUNE_TIER1, ...SUNE_TIER2].map((e) => [e.code, e]),
);

const isEnglish = (locale: string | undefined): boolean =>
  !locale || matchLocale(locale, (tag) => tag === 'en' || undefined) === true;

/**
 * The text of one need for a locale: the SUNE default. An unknown code gets the
 * code as display and an empty description. The SUNE descriptions are English:
 * another locale gets none.
 */
export function needText(code: string, ctx: NeedTextContext = {}): NeedText {
  const entry = ENTRIES.get(code);
  return {
    display: entry?.display ?? code,
    description: isEnglish(ctx.locale) ? (entry?.description ?? '') : '',
  };
}

/** The SUNE texts are English: another locale, or a missing text, gets no field. */
export function needExplanation(
  code: string,
  ctx: NeedTextContext = {},
): NeedExplanation {
  const entry = ENTRIES.get(code);
  if (!entry || !isEnglish(ctx.locale)) return {};
  const { name, definition, tellApart } = entry;
  return {
    formal_name: name,
    definition,
    ...(tellApart && { tell_apart: tellApart }),
  };
}

export const nearNeeds = (code: string): string[] => [
  ...(ENTRIES.get(code)?.nearNeeds ?? []),
];

/** The description field of a need option or intent; absent when there is no text. */
export function needDescription(
  code: string,
  ctx: NeedTextContext,
): { description?: string } {
  const { description } = needText(code, ctx);
  return description ? { description } : {};
}
