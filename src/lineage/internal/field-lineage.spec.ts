import { readFileSync } from 'fs';
import { join } from 'path';
import { columnsOfEvent, columnVerdict } from './field-lineage';
import { loadFixture } from './testing/fixture-sources';

/**
 * Field Lineage must give Record Push's verdicts exactly. field-lineage-parity.json is the
 * Whatcom service_translations compiled SQL run through dagster's parser (dagster #891), with
 * lib.delivery.lineage_map.trace_sql's verdicts for the same SQL as the expected answers.
 */
const parity = JSON.parse(
  readFileSync(join(__dirname, 'testing', 'field-lineage-parity.json'), 'utf8'),
) as {
  sourcePrefix: string;
  event: Record<string, unknown>;
  expected: { column: string; verdict: string; sources: string[] }[];
};

describe('Field Lineage', () => {
  it("gives trace_sql's verdict and sources for every column (prefix from the lineage spec)", () => {
    const got = columnsOfEvent(parity.event, parity.sourcePrefix);
    expect(parity.expected.length).toBeGreaterThan(10);
    for (const want of parity.expected) {
      const col = got.find((c) => c.column === want.column);
      expect([want.column, col?.verdict, col?.sources]).toEqual([
        want.column,
        want.verdict,
        want.sources,
      ]);
    }
    expect(new Set(got.map((c) => c.verdict))).toEqual(
      new Set(['copy', 'id', 'transformed', 'constant']),
    );
  });

  it('gives the same answers when it infers the source tables from *_SOURCE inputs', () => {
    const withPrefix = columnsOfEvent(parity.event, parity.sourcePrefix);
    const inferred = columnsOfEvent(parity.event, null);
    expect(inferred.map((c) => [c.column, c.verdict, c.sources])).toEqual(
      withPrefix.map((c) => [c.column, c.verdict, c.sources]),
    );
  });

  it('is untraceable for lineage written before the producer stored traces', () => {
    const before = loadFixture().events.find(
      (e) =>
        e.job?.name === 'service' &&
        String(e.outputs?.[0]?.name).includes('DUPAGEC211'),
    )!;
    const columns = columnsOfEvent(before, 'WELLSKY_');
    expect(columns.length).toBeGreaterThan(0);
    expect(new Set(columns.map((c) => c.verdict))).toEqual(
      new Set(['untraceable']),
    );
  });

  it("applies column_verdict's rule", () => {
    const copy = {
      table: 'AIRTABLE_SERVICE',
      field: 'NAME',
      steps: ['copy' as const],
    };
    const isSource = (t: string) => t.startsWith('AIRTABLE_');
    expect(columnVerdict([copy], isSource).verdict).toBe('copy');
    expect(
      columnVerdict([copy, { ...copy, field: 'ALT' }], isSource).verdict,
    ).toBe('transformed');
    expect(
      columnVerdict([{ ...copy, steps: ['id', 'copy'] }], isSource).verdict,
    ).toBe('id');
    expect(
      columnVerdict([{ ...copy, steps: ['other'] }], isSource).verdict,
    ).toBe('transformed');
    expect(
      columnVerdict([{ ...copy, table: 'STG_SOMETHING' }], isSource).verdict,
    ).toBe('constant');
    expect(columnVerdict([], isSource).verdict).toBe('constant');
  });
});
