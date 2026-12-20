import { columnsOfEvent, linkFields } from './field-lineage';

/**
 * An id column's link fields (dagster ISS-3107): how a row came to belong to the record its id
 * names. Whatcom's phones are unpacked from each owner's Phones list, so phone.service_at_location_id
 * is placed through AIRTABLE_RESOURCE.PHONES. Record Push generates the Resource's Phones from it.
 */
const isSource = (t: string) => t.startsWith('AIRTABLE_');

function event(fields: Record<string, unknown>): Record<string, unknown> {
  return {
    job: { name: 'phone' },
    outputs: [
      {
        facets: {
          columnLineage: {
            fields: Object.fromEntries(
              Object.keys(fields).map((c) => [c, { inputFields: [] }]),
            ),
          },
          c211FieldTrace: { fields },
        },
      },
    ],
  };
}

const idLeaf = {
  table: 'AIRTABLE_RESOURCE',
  field: 'ID',
  steps: ['copy', 'id'],
};

describe('Field Lineage links', () => {
  it("serves an id column's stored link fields, nearest first", () => {
    const [col] = columnsOfEvent(
      event({
        service_id: {
          leaves: [idLeaf],
          links: ['AIRTABLE_SERVICE.PHONES', 'AIRTABLE_RESOURCE.SERVICE'],
          transformationDescription: 'UUID_STRING(...)',
        },
      }),
      'AIRTABLE_',
    );
    expect(col.verdict).toBe('id');
    expect(col.links).toEqual([
      'AIRTABLE_SERVICE.PHONES',
      'AIRTABLE_RESOURCE.SERVICE',
    ]);
  });

  it('is null for a trace stored before links, and for a column that is not an id', () => {
    const cols = columnsOfEvent(
      event({
        service_id: { leaves: [idLeaf] },
        number: {
          leaves: [
            { table: 'AIRTABLE_PHONE', field: 'NUMBER', steps: ['copy'] },
          ],
          links: ['AIRTABLE_RESOURCE.PHONES'],
        },
      }),
      'AIRTABLE_',
    );
    expect(cols.map((c) => [c.column, c.links])).toEqual([
      ['number', null],
      ['service_id', null],
    ]);
  });

  it('is null for an untraceable column', () => {
    const untraceable = {
      job: { name: 'phone' },
      outputs: [
        {
          facets: {
            columnLineage: { fields: { service_id: { inputFields: [] } } },
          },
        },
      ],
    };
    expect(columnsOfEvent(untraceable, 'AIRTABLE_')[0].links).toBeNull();
  });

  it("keeps only the writer's source tables, upper case", () => {
    expect(
      linkFields(
        ['airtable_resource.phones', 'NORSE_ELT.X', 42, 'nodot'],
        isSource,
      ),
    ).toEqual(['AIRTABLE_RESOURCE.PHONES']);
    expect(linkFields(['NORSE_ELT.X'], isSource)).toBeNull();
    expect(linkFields(undefined, isSource)).toBeNull();
  });
});
