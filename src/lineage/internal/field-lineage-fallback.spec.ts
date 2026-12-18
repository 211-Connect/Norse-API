import { readFileSync } from 'fs';
import { join } from 'path';
import { columnsOfEvent, fallbackOrder, LeafEntry } from './field-lineage';

/**
 * A fallback column's sources in the writer's order (ISS-3096). Whatcom publishes a service's
 * description from Resource Description, else the Service's Description; Record Push places a new
 * record's value in the first. The producer stores each leaf's place in the COALESCE as rank.
 */
const parity = JSON.parse(
  readFileSync(join(__dirname, 'testing', 'field-lineage-parity.json'), 'utf8'),
) as { sourcePrefix: string; event: Record<string, any> };

const isSource = (t: string) => t.startsWith('AIRTABLE_');
const leaf = (
  table: string,
  field: string,
  rank?: number,
  steps: LeafEntry['steps'] = ['copy', 'other', 'copy'],
): LeafEntry => ({
  table,
  field,
  steps,
  ...(rank === undefined ? {} : { rank }),
});

/** The parity event as the ranking producer writes it: description's leaves carry their place. */
function withRanks(): Record<string, any> {
  const event = structuredClone(parity.event);
  const fields = event.outputs[0].facets.c211FieldTrace.fields;
  for (const l of fields.description.leaves) {
    if (l.table === 'AIRTABLE_RESOURCE' && l.field === 'RESOURCE_DESCRIPTION')
      l.rank = 0;
    if (l.table === 'AIRTABLE_SERVICE' && l.field === 'DESCRIPTION') l.rank = 1;
  }
  return event;
}

describe('Field Lineage fallback order', () => {
  it("gives the writer's order for a ranked fallback", () => {
    const col = columnsOfEvent(withRanks(), parity.sourcePrefix).find(
      (c) => c.column === 'description',
    )!;
    expect(col.verdict).toBe('transformed');
    expect(col.fallback).toEqual([
      'AIRTABLE_RESOURCE.RESOURCE_DESCRIPTION',
      'AIRTABLE_SERVICE.DESCRIPTION',
    ]);
    // The sources stay sorted, as before: the order is only in fallback.
    expect(col.sources).toEqual([
      'AIRTABLE_RESOURCE.RESOURCE_DESCRIPTION',
      'AIRTABLE_SERVICE.DESCRIPTION',
    ]);
  });

  it('is null for a trace written before leaves carried a rank, and for every other column', () => {
    const cols = columnsOfEvent(parity.event, parity.sourcePrefix);
    expect(cols.every((c) => c.fallback === null)).toBe(true);
    const ranked = columnsOfEvent(withRanks(), parity.sourcePrefix);
    expect(
      ranked.filter((c) => c.fallback !== null).map((c) => c.column),
    ).toEqual(['description']);
  });

  it.each([
    ['one source', [leaf('AIRTABLE_SERVICE', 'EMAIL', 0)]],
    [
      'a source without a rank',
      [
        leaf('AIRTABLE_RESOURCE', 'EMAIL', 0),
        leaf('AIRTABLE_SERVICE', 'EMAIL'),
      ],
    ],
    [
      'two sources at one place',
      [
        leaf('AIRTABLE_RESOURCE', 'EMAIL', 0),
        leaf('AIRTABLE_SERVICE', 'EMAIL', 0),
      ],
    ],
    [
      'a key built from ids',
      [
        leaf('AIRTABLE_RESOURCE', 'ID', 0, ['id', 'other']),
        leaf('AIRTABLE_SERVICE', 'ID', 1),
      ],
    ],
    [
      'a second transformation',
      [
        leaf('AIRTABLE_RESOURCE', 'EMAIL', 0, ['other', 'other']),
        leaf('AIRTABLE_SERVICE', 'EMAIL', 1),
      ],
    ],
  ])('is null for %s', (_name, leaves) => {
    expect(fallbackOrder(leaves, isSource)).toBeNull();
  });

  it('orders by rank, not by leaf order', () => {
    expect(
      fallbackOrder(
        [
          leaf('AIRTABLE_SERVICE', 'EMAIL', 1),
          leaf('AIRTABLE_RESOURCE', 'EMAIL', 0),
          leaf('OTHER', 'X', 0),
        ],
        isSource,
      ),
    ).toEqual(['AIRTABLE_RESOURCE.EMAIL', 'AIRTABLE_SERVICE.EMAIL']);
  });
});
