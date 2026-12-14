/**
 * One comparison between a raw source value and the text a person saw (ADR 0039 decision 7).
 *
 * Must give the same answer as dagster's lib/provenance/resolver.py `values_match`: the raw
 * value is turned into one text form (numbers without trailing zeros or exponent, booleans as
 * `true`/`false`, timestamps as Python's `isoformat()`), then both sides take the steps a
 * copy may take (trim, '' as NULL).
 */

/** A warehouse value with the Snowflake type of its column (upper case, e.g. TEXT, FIXED). */
export interface TypedValue {
  type: string;
  value: unknown;
}

const NUMBER_TYPES = new Set([
  'NUMBER',
  'FIXED',
  'REAL',
  'FLOAT',
  'DECIMAL',
  'INTEGER',
]);
const TIMESTAMP_TYPES = new Set([
  'TIMESTAMP_NTZ',
  'TIMESTAMP_LTZ',
  'TIMESTAMP_TZ',
  'TIMESTAMP',
]);

/** A decimal string without trailing zeros or exponent, as Python's `format(Decimal(x).normalize(), 'f')`. */
export function normalizeDecimal(text: string): string {
  const trimmed = text.trim();
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(trimmed);
  if (!match || (match[2] === '' && (match[3] ?? '') === '')) return trimmed;
  const sign = match[1] === '-' ? '-' : '';
  let digits = (match[2] || '') + (match[3] || '');
  let point = (match[2] || '').length + (match[4] ? parseInt(match[4], 10) : 0);
  // Strip leading zeros, keeping the decimal point position.
  while (digits.length > 0 && digits[0] === '0') {
    digits = digits.slice(1);
    point -= 1;
  }
  digits = digits.replace(/0+$/, '');
  if (digits === '') return '0';
  let out: string;
  if (point <= 0) out = '0.' + '0'.repeat(-point) + digits;
  else if (point >= digits.length)
    out = digits + '0'.repeat(point - digits.length);
  else out = digits.slice(0, point) + '.' + digits.slice(point);
  return sign + out;
}

/** 'YYYY-MM-DD HH:MI:SS[.fffffffff]' (or with T) as Python's `datetime.isoformat()`. */
export function isoTimestamp(text: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d+))?/.exec(
    text.trim(),
  );
  if (!m) return text;
  const micro = (m[3] ?? '').padEnd(6, '0').slice(0, 6);
  return `${m[1]}T${m[2]}${/^0+$/.test(micro) ? '' : '.' + micro}`;
}

function primitiveText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number' || typeof value === 'bigint')
    return normalizeDecimal(String(value));
  return JSON.stringify(value);
}

/** The raw value in the one text form both resolvers compare. */
export function asText(raw: TypedValue): string | null {
  const { value } = raw;
  if (value === null || value === undefined) return null;
  const type = raw.type.toUpperCase();
  if (NUMBER_TYPES.has(type)) return normalizeDecimal(String(value));
  if (TIMESTAMP_TYPES.has(type)) return isoTimestamp(String(value));
  if (type === 'BOOLEAN')
    return value === true || String(value).toLowerCase() === 'true'
      ? 'true'
      : 'false';
  return primitiveText(value);
}

/** The steps a copy may take: trim, and '' as NULL. */
export function afterCopySteps(text: string | null): string | null {
  if (text === null) return null;
  const trimmed = text.trim();
  return trimmed === '' ? null : trimmed;
}

/** Whether `raw` is the value a person saw as `shown`. */
export function valuesMatch(raw: TypedValue, shown: string | null): boolean {
  return afterCopySteps(asText(raw)) === afterCopySteps(shown);
}

/** A JSON value found inside an object column (a nested path), as a TypedValue. */
export function jsonValue(value: unknown): TypedValue {
  if (typeof value === 'number') return { type: 'NUMBER', value };
  if (typeof value === 'boolean') return { type: 'BOOLEAN', value };
  return { type: 'TEXT', value: value ?? null };
}
