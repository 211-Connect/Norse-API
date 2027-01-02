import { am } from './am';
import { es } from './es';
import { ko } from './ko';
import { ru } from './ru';
import { vi } from './vi';
import { zhHans } from './zh-hans';

/** Raw strings of one language. Every key is optional: a missing key falls back to English. */
export interface RawTable {
  stems: Partial<Record<StemKey, string>>;
  /** U-0 (danger question only) .. U-4 */
  urgency: Record<string, string>;
  /** SUNE need code -> display name */
  needs: Record<string, string>;
}

export type StemKey =
  | 'urgencyAsk'
  | 'urgencyConfirm'
  | 'start'
  | 'noMatch'
  | 'area'
  | 'notice'
  | 'spread'
  | 'broaden'
  | 'broadenAreas'
  | 'phoneLine';

/**
 * Lowercase language code (as `parseExactLanguage` returns it) -> table.
 * English has none. Every string is machine-translated and waits for WA staff.
 */
export const LOCALE_TABLES: Readonly<Record<string, RawTable>> = {
  es,
  vi,
  ru,
  ko,
  am,
  'zh-hans': zhHans,
};
