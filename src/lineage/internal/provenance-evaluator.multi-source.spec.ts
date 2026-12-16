import { evaluateCell } from './provenance-evaluator';
import {
  fixtureCases,
  fixtureSources,
  loadFixture,
  withOverlay,
} from './testing/fixture-sources';

/**
 * A record can have several source rows (ISS-3064). Whatcom's Airtable Resource is a
 * service-at-location row linking one Service, so a Whatcom service records its Resource row
 * and its Service row. Each field reads the row whose table its column lineage names: a Service
 * field the Service record, a Resource field the Resource record. Only the record's newest run
 * counts.
 */
describe('a record with several source rows', () => {
  const base = fixtureCases().find(
    (c) =>
      c.id === 'whatcom-service-application-process-search-source-row-missing',
  )!;
  const PROV = 'NORSE_ELT.WHATCOMCOU_V2.PROV_RECORD_LINEAGE';
  const SERVICE_TRANSLATIONS = '6ae0cbd3dd7170c56583d0a8';
  const HSDS_ID = 'cdd28706-aba5-5376-a440-3a0a4e19fe35';
  const RUN = '8e169418-f35c-4c26-954c-669c80f72d0e';
  const RESOURCE = 'airtable_source.whatcomcou_v2.airtable_resource';
  const SERVICE = 'airtable_source.whatcomcou_v2.airtable_service';
  const RESOURCE_ID = 'reckoNC9HmM7Yjt1l';
  const SERVICE_ID = 'recSERVICE000001';
  const SHOWN = base.request.shownValue as string;

  /** The fixture's Whatcom service, recorded with its Resource row and its Service row. */
  function twoRows(opts: {
    serviceValue: string;
    resourceTransportation?: string;
    inputs?: Array<{ name: string; field: string }>;
    serviceRun?: string;
  }) {
    const f = withOverlay(loadFixture(), [
      {
        table: PROV,
        op: 'set',
        where: { HSDS_RECORD_ID: HSDS_ID },
        values: { SOURCE_TABLE_ID: RESOURCE, SOURCE_RECORD_ID: RESOURCE_ID },
      },
      {
        table: PROV,
        op: 'insert',
        row: {
          RECORD_LINEAGE_ID: 'iss3064-service-row',
          HSDS_RECORD_ID: HSDS_ID,
          SOURCE_TABLE_ID: SERVICE,
          SOURCE_RECORD_ID: SERVICE_ID,
          DAGSTER_RUN_ID: opts.serviceRun ?? RUN,
          // Older than the Resource row (08:50:56) in the same run, so "the newest row" alone
          // would never reach it.
          CREATED_AT: opts.serviceRun
            ? '2026-11-01 00:00:00.000'
            : '2026-11-30 08:50:30.000',
        },
      },
      {
        table: 'AIRTABLE_SOURCE.WHATCOMCOU_V2.AIRTABLE_SERVICE',
        op: 'insert',
        row: { ID: SERVICE_ID, APPLICATION_PROCESS: opts.serviceValue },
      },
      {
        table: 'AIRTABLE_SOURCE.WHATCOMCOU_V2.AIRTABLE_RESOURCE',
        op: 'insert',
        row: {
          ID: RESOURCE_ID,
          TRANSPORTATION: opts.resourceTransportation ?? 'Bus route 3',
          SERVICE_DELIVERY_TYPE: 'Physical',
        },
      },
      ...(opts.inputs
        ? [
            {
              document: SERVICE_TRANSLATIONS,
              op: 'set',
              path: [
                'outputs',
                0,
                'facets',
                'columnLineage',
                'fields',
                'application_process',
                'inputFields',
              ],
              value: opts.inputs.map((i) => ({ namespace: 'snowflake', ...i })),
            },
          ]
        : []),
    ]);
    return fixtureSources(f);
  }

  const ask = (sources: ReturnType<typeof fixtureSources>) =>
    evaluateCell({ key: 'k', ...base.request }, 'WHATCOMCOU_V2', sources);

  it('reads a Service field from the Service row', async () => {
    const r = await ask(twoRows({ serviceValue: SHOWN }));
    expect(r.eligibility).toEqual({
      eligible: true,
      target: {
        table: SERVICE,
        recordId: SERVICE_ID,
        column: 'APPLICATION_PROCESS',
      },
    });
    expect(r.epoch).toBe(RUN);
    expect(r.explanation).toMatchObject({
      sourceTable: SERVICE,
      sourceRecordId: SERVICE_ID,
    });
  });

  it('reads a Resource column from the Resource row when it comes first and matches', async () => {
    const r = await ask(
      twoRows({
        serviceValue: 'Something else',
        resourceTransportation: SHOWN,
        inputs: [
          {
            name: 'AIRTABLE_SOURCE.WHATCOMCOU_V2.AIRTABLE_RESOURCE',
            field: 'TRANSPORTATION',
          },
          {
            name: 'AIRTABLE_SOURCE.WHATCOMCOU_V2.AIRTABLE_SERVICE',
            field: 'APPLICATION_PROCESS',
          },
        ],
      }),
    );
    expect(r.eligibility).toEqual({
      eligible: true,
      target: {
        table: RESOURCE,
        recordId: RESOURCE_ID,
        column: 'TRANSPORTATION',
      },
    });
  });

  it('falls through to the next row in lineage order, as COALESCE does', async () => {
    const r = await ask(
      twoRows({
        serviceValue: SHOWN,
        inputs: [
          {
            name: 'AIRTABLE_SOURCE.WHATCOMCOU_V2.AIRTABLE_RESOURCE',
            field: 'TRANSPORTATION',
          },
          {
            name: 'AIRTABLE_SOURCE.WHATCOMCOU_V2.AIRTABLE_SERVICE',
            field: 'APPLICATION_PROCESS',
          },
        ],
      }),
    );
    expect(r.eligibility).toEqual({
      eligible: true,
      target: {
        table: SERVICE,
        recordId: SERVICE_ID,
        column: 'APPLICATION_PROCESS',
      },
    });
  });

  it('refuses with the first row the lineage names when no row matches', async () => {
    const r = await ask(
      twoRows({
        serviceValue: 'Something else',
        inputs: [
          {
            name: 'AIRTABLE_SOURCE.WHATCOMCOU_V2.AIRTABLE_RESOURCE',
            field: 'TRANSPORTATION',
          },
          {
            name: 'AIRTABLE_SOURCE.WHATCOMCOU_V2.AIRTABLE_SERVICE',
            field: 'APPLICATION_PROCESS',
          },
        ],
      }),
    );
    expect(r.eligibility).toMatchObject({
      eligible: false,
      refusal: { reason: 'no_candidate_matches' },
    });
    expect(r.explanation).toMatchObject({ sourceTable: RESOURCE });
  });

  it('ignores a source row from an older run', async () => {
    const r = await ask(
      twoRows({ serviceValue: SHOWN, serviceRun: '00000000-old-run' }),
    );
    expect(r.eligibility).toMatchObject({
      eligible: false,
      refusal: { reason: 'lineage_table_mismatch' },
    });
  });
});
