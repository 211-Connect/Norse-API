import {
  afterCopySteps,
  asText,
  isoTimestamp,
  normalizeDecimal,
  valuesMatch,
} from './value-text';

/** The same cases as dagster lib/provenance/tests/test_value_comparison.py (ISS-2996). */
describe('value text', () => {
  it.each([
    [{ type: 'FIXED', value: '18' }, '18'],
    [{ type: 'NUMBER', value: '18.0' }, '18'],
    [{ type: 'REAL', value: 18.0 }, '18'],
    [{ type: 'NUMBER', value: '0.50' }, '0.5'],
    [{ type: 'NUMBER', value: '44.391173' }, '44.391173'],
    [{ type: 'BOOLEAN', value: true }, 'true'],
    [{ type: 'BOOLEAN', value: false }, 'false'],
    [{ type: 'DATE', value: '2026-01-05' }, '2026-01-05'],
    [
      { type: 'TIMESTAMP_NTZ', value: '2026-01-05 08:30:00.000000000' },
      '2026-01-05T08:30:00',
    ],
    [{ type: 'TEXT', value: ' 555-0100 ' }, '555-0100'],
    [{ type: 'TEXT', value: '' }, null],
    [{ type: 'TEXT', value: null }, null],
    [{ type: 'TEXT', value: 'Food Pantry' }, 'Food Pantry'],
  ])('%j matches %j', (raw, shown) => {
    expect(valuesMatch(raw, shown)).toBe(true);
  });

  it.each([
    [{ type: 'FIXED', value: '18' }, '18.5'],
    [{ type: 'BOOLEAN', value: true }, 'True'],
    [{ type: 'TEXT', value: '8:00 AM' }, '08:00:00'],
    [{ type: 'TEXT', value: 'food pantry' }, 'Food Pantry'],
    [{ type: 'TEXT', value: null }, 'x'],
  ])('%j does not match %j', (raw, shown) => {
    expect(valuesMatch(raw, shown)).toBe(false);
  });

  it('normalizes decimals as Python Decimal.normalize() with format f', () => {
    expect(normalizeDecimal('1.2300')).toBe('1.23');
    expect(normalizeDecimal('1E+1')).toBe('10');
    expect(normalizeDecimal('1.5e-3')).toBe('0.0015');
    expect(normalizeDecimal('-0.0')).toBe('0');
    expect(normalizeDecimal('007')).toBe('7');
  });

  it('writes timestamps as Python datetime.isoformat()', () => {
    expect(isoTimestamp('2026-12-11 11:12:58.934000000')).toBe(
      '2026-12-11T11:12:58.934000',
    );
    expect(isoTimestamp('2026-12-11 11:12:58')).toBe('2026-12-11T11:12:58');
  });

  it('treats text after the copy steps', () => {
    expect(afterCopySteps('  x ')).toBe('x');
    expect(asText({ type: 'OBJECT', value: { a: 1 } })).toBe('{"a":1}');
  });
});
