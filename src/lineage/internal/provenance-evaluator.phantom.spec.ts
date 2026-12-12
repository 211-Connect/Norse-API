import { evaluateCell } from './provenance-evaluator';
import {
  fixtureCases,
  fixtureSources,
  loadFixture,
} from './testing/fixture-sources';

/**
 * Stored lineage can name a source column the raw table does not have: the parser credits dbt
 * variables (tenant_id, resource_writer_id) to the FROM table (DuPage, 2026-12-12: 72 such
 * inputs). Selecting one would be a Snowflake error and so a 503; it refuses instead, and a
 * real candidate next to it still answers.
 */
describe('a candidate column the source table does not have', () => {
  const base = fixtureCases().find(
    (c) => c.id === 'dupage-service-application-process-eligible',
  )!;
  const SERVICE_TRANSLATIONS = '6a5ff4fc9064bd9e67c1756f';

  function withInputs(inputs: Array<{ name: string; field: string }>) {
    const fixture = loadFixture();
    const event = fixture.events.find((e) => e._id === SERVICE_TRANSLATIONS)!;
    event.outputs[0].facets.columnLineage.fields.application_process.inputFields =
      inputs;
    return fixtureSources(fixture);
  }

  it('is ignored when a real candidate sits next to it', async () => {
    const sources = withInputs([
      { name: 'WELLSKY_SOURCE.DUPAGEC211.WELLSKY_SERVICE', field: 'TENANT_ID' },
      {
        name: 'WELLSKY_SOURCE.DUPAGEC211.WELLSKY_SERVICE',
        field: 'APPLICATION_PROCESS',
      },
    ]);
    const r = await evaluateCell(
      { key: 'k', ...base.request },
      'DUPAGEC211',
      sources,
    );
    expect(r.eligibility).toEqual({
      eligible: true,
      target: (base.expected as { target: unknown }).target,
    });
  });

  it('refuses, never errors, when every candidate is missing', async () => {
    const sources = withInputs([
      { name: 'WELLSKY_SOURCE.DUPAGEC211.WELLSKY_SERVICE', field: 'TENANT_ID' },
    ]);
    const r = await evaluateCell(
      { key: 'k', ...base.request },
      'DUPAGEC211',
      sources,
    );
    expect(r.eligibility).toMatchObject({
      eligible: false,
      refusal: { reason: 'lineage_table_mismatch', settles: false },
    });
  });
});
