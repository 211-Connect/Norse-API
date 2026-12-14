import { evaluateCell } from './provenance-evaluator';
import {
  fixtureCases,
  fixtureSources,
  loadFixture,
  withOverlay,
} from './testing/fixture-sources';

/**
 * Every case of the shared lineage fixture (dagster #889, ISS-2991): the contract Norse-API's
 * port and dagster's producer both answer to (ADR 0039 decision 4).
 */
describe('Value Provenance against the shared lineage fixture', () => {
  const base = loadFixture();
  const cases = fixtureCases();

  it('has the 25 cases and covers all 17 refusal reasons', () => {
    expect(cases).toHaveLength(25);
    const reasons = new Set(
      cases.flatMap((c) =>
        c.expected.eligibility === 'refused' ? [c.expected.reason] : [],
      ),
    );
    expect(reasons.size).toBe(17);
  });

  it.each(cases.map((c) => [c.id, c] as const))('%s', async (_id, c) => {
    const fixture = withOverlay(base, c.overlay);
    const sources = fixtureSources(fixture);
    const schema = await sources.warehouse.writerSchema(
      c.request.resourceWriterId,
    );
    expect(schema).not.toBeNull();
    const result = await evaluateCell(
      { key: c.id, ...c.request },
      schema!,
      sources,
    );

    expect(result.key).toBe(c.id);
    if (c.expected.eligibility === 'eligible') {
      expect(result.eligibility).toEqual({
        eligible: true,
        target: c.expected.target,
      });
    } else {
      expect(result.eligibility).toMatchObject({
        eligible: false,
        refusal: { reason: c.expected.reason, settles: c.expected.settles },
      });
    }
  });
});
