import { isFullLanguage, matchLocale } from '../../common/locales';
import { LOCALE_TABLES } from './locales';
import { STEMS } from './config';
import { needText } from './need-text';
import {
  Clarification,
  Question,
  QuestionKind,
  QuestionOption,
  RulesSignals,
} from './types';

/** Languages with the full v2 features (Lucas 2026-11-20). Every other locale gets the danger question only. */
export const isFullV2Locale = (lang: string | undefined): boolean =>
  !lang || !!matchLocale(lang, (t) => (isFullLanguage(t) ? t : undefined));

/**
 * For a limited locale the danger question needs a keyword-floor hit. The
 * model score alone gives no emergency band (score 0, band none).
 */
export function floorOnlyEmergency(signals: RulesSignals): RulesSignals {
  const e = signals.emergency;
  // An error stays an error (band `unknown` keeps the danger question, and the
  // answer is not cached). Only a score the floor checked and did not hit
  // (`floor_hit === false`) is dropped; an unknown floor (null/undefined) keeps
  // the model score, so a missing floor never hides the danger question.
  if (!e || e.status !== 'ok' || e.floor_hit !== false) return signals;
  return { ...signals, emergency: { status: 'ok', score: 0 } };
}

const text = (
  group: Partial<Record<string, string>> | undefined,
  key: string | null | undefined,
): string | undefined => (key ? group?.[key] : undefined);

/** The name of a need in `lang`; the English name when that language has none. */
export const needName = (code: string, lang: string | undefined): string =>
  text(matchLocale(lang, (t) => LOCALE_TABLES[t])?.needs, code) ??
  needText(code).display;

const STEM_OF_KIND: Record<QuestionKind, keyof typeof STEMS> = {
  emergency: 'urgencyAsk',
  urgency_ask: 'urgencyAsk',
  urgency_confirm: 'urgencyConfirm',
  start: 'start',
  spread: 'spread',
  no_match: 'noMatch',
  area: 'area',
  broaden: 'broaden',
};

const stemKeyOf = (q: Question): keyof typeof STEMS =>
  q.reason === 'broaden_areas' ? 'broadenAreas' : STEM_OF_KIND[q.kind];

/**
 * Translates question stems, answer labels, urgency labels and need display
 * names into `lang` (lowercase code). A missing key keeps the English text.
 * English, and a language without a table, return the input object unchanged.
 * Pure: the input is not mutated.
 */
export function localizeClarification(
  clarification: Clarification,
  lang: string | undefined,
): Clarification {
  const table = matchLocale(lang, (t) => LOCALE_TABLES[t]);
  if (!table) return clarification;

  const option = (o: QuestionOption): QuestionOption => {
    let label: string | undefined;
    if (o.parameter === 'needs' || o.parameter === 'not_needed') {
      label = text(table.needs, o.value);
    } else if (o.parameter === 'urgency') {
      label = text(table.urgency, o.value);
    }
    return label ? { ...o, label } : o;
  };

  const question = (q: Question): Question => {
    const template = text(table.stems, stemKeyOf(q));
    const stem = template
      ?.replace('{area}', () => needName(q.about as string, lang))
      .replace('{word}', () => q.word ?? '');
    return {
      ...q,
      stem: stem ?? q.stem,
      options: q.options.map((o) => option(o)),
    };
  };

  const noticeText = text(table.stems, 'notice');
  const notice =
    clarification.notice && noticeText
      ? { ...clarification.notice, text: noticeText }
      : clarification.notice;
  const phoneLineText = text(table.stems, 'phoneLine');
  const phone_line =
    clarification.phone_line &&
    clarification.phone_line.label === STEMS.phoneLine &&
    phoneLineText
      ? { ...clarification.phone_line, label: phoneLineText }
      : clarification.phone_line;
  return {
    ...clarification,
    questions: clarification.questions.map(question),
    ...(notice && { notice }),
    ...(phone_line && { phone_line }),
  };
}
