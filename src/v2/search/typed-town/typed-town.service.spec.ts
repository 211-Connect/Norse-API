import { ElasticsearchService } from '@nestjs/elasticsearch';
import { RegionService } from 'src/region/internal';
import { MetricsService } from 'src/metrics/metrics.service';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { runTrackingDegraded } from 'src/common/degraded/degraded-scope';
import type { EarlyTownSignals } from 'src/search/hybrid-search.service';
import { TypedTownService } from './typed-town.service';

const claimOk = (orgNames: string[] = []): Promise<EarlyTownSignals> =>
  Promise.resolve({ wordDocs: null, claim: { status: 'ok', orgNames } });

const TENANT = '11111111-1111-4111-8111-111111111111';

const statesResponse = (
  total: number,
  buckets: { key: string; doc_count: number }[],
  cities: { key: string; doc_count: number }[] = [],
) => ({
  hits: { total: { value: total, relation: 'eq' } },
  aggregations: { states: { buckets }, cities: { buckets: cities } },
});

const SPOKANE = {
  region: {
    id: 'place:5367000',
    type: 'place',
    name: 'Spokane',
    state: 'WA',
  },
  names: ['Spokane', 'Spokane city'],
};

function build() {
  const search = jest.fn();
  const existsAlias = jest.fn().mockResolvedValue(false);
  const namedIn = jest.fn().mockResolvedValue([]);
  const service = new TypedTownService(
    { search, indices: { existsAlias } } as unknown as ElasticsearchService,
    {
      getOrSet: (_key: string, compute: () => Promise<unknown>) => compute(),
    } as unknown as RequestCacheService,
    {
      observeDownstream: (
        _a: string,
        _b: string,
        run: () => Promise<unknown>,
      ) => run(),
    } as unknown as MetricsService,
    { namedIn } as unknown as RegionService,
  );
  return { service, search, existsAlias, namedIn };
}

describe('TypedTownService', () => {
  let now = 1_000_000;

  beforeEach(() => {
    now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('tenantPlaces', () => {
    it('counts states on the tenant documents of the hybrid index', async () => {
      const { service, search } = build();
      search.mockResolvedValue(
        statesResponse(1000, [
          { key: 'WA', doc_count: 900 },
          { key: 'OR', doc_count: 100 },
        ]),
      );

      await service.tenantPlaces(TENANT, 'en');

      expect(search).toHaveBeenCalledTimes(1);
      expect(search.mock.calls[0][0]).toEqual({
        index: 'hybrid_search_resources_en',
        size: 0,
        track_total_hits: true,
        query: { term: { tenant_id: TENANT } },
        aggs: {
          states: {
            terms: { field: 'location.physical_address.state', size: 10 },
          },
          cities: {
            terms: { field: 'location.physical_address.city', size: 5000 },
          },
        },
      });
    });

    it('folds the city names and sums duplicates', async () => {
      const { service, search } = build();
      search.mockResolvedValue(
        statesResponse(
          1000,
          [{ key: 'WA', doc_count: 1000 }],
          [
            { key: 'Spokane', doc_count: 700 },
            { key: 'SPOKANE ', doc_count: 50 },
            { key: 'Coeur d’Alene', doc_count: 9 },
          ],
        ),
      );
      const { cityDocs } = await service.tenantPlaces(TENANT, 'en');
      expect(cityDocs.get('spokane')).toBe(750);
      expect(cityDocs.get('coeur dalene')).toBe(9);
    });

    it('keeps the states that hold at least 1% of the documents', async () => {
      const { service, search } = build();
      search.mockResolvedValue(
        statesResponse(1000, [
          { key: 'WA', doc_count: 985 },
          { key: 'OR', doc_count: 10 },
          { key: 'ID', doc_count: 5 },
        ]),
      );
      expect((await service.tenantPlaces(TENANT, 'en')).states).toEqual([
        'WA',
        'OR',
      ]);
    });

    it('answers from the cache for an hour', async () => {
      const { service, search } = build();
      search.mockResolvedValue(
        statesResponse(10, [{ key: 'WA', doc_count: 10 }]),
      );
      await service.tenantPlaces(TENANT, 'en');
      now += 59 * 60 * 1000;
      await service.tenantPlaces(TENANT, 'es');
      expect(search).toHaveBeenCalledTimes(1);
      now += 2 * 60 * 1000;
      await service.tenantPlaces(TENANT, 'en');
      expect(search).toHaveBeenCalledTimes(2);
    });

    it('throws on failure and does not cache it', async () => {
      const { service, search } = build();
      search.mockRejectedValueOnce(new Error('boom'));
      await expect(service.tenantPlaces(TENANT, 'en')).rejects.toThrow('boom');
      search.mockResolvedValue(
        statesResponse(10, [{ key: 'WA', doc_count: 10 }]),
      );
      expect((await service.tenantPlaces(TENANT, 'en')).states).toEqual(['WA']);
      expect(search).toHaveBeenCalledTimes(2);
    });
  });

  describe('resolve', () => {
    it('applies the town the lookup found', async () => {
      const { service, search, namedIn } = build();
      search.mockResolvedValue(
        statesResponse(10, [{ key: 'WA', doc_count: 10 }]),
      );
      namedIn.mockResolvedValue([SPOKANE]);

      const out = await service.resolve(
        'Food bank Spokane',
        TENANT,
        'en',
        claimOk(),
      );

      expect(out).toEqual({
        kind: 'apply',
        region: SPOKANE.region,
        matched_text: 'spokane',
      });
      const [slices, states] = namedIn.mock.calls[0];
      expect(slices.names).toContain('spokane');
      expect(states).toEqual(['WA']);
    });

    it.each([
      ['spokane transit', ['Spokane Transit Authority'], 'offer'],
      ['moses lake general labor jobs', [], 'apply'],
      [
        'catholic charities spokane',
        ['Catholic Charities Eastern Washington'],
        'apply',
      ],
    ])('%s with claimed orgs %j gives %s', async (text, orgNames, kind) => {
      const { service, search, namedIn } = build();
      search.mockResolvedValue(
        statesResponse(10, [{ key: 'WA', doc_count: 10 }]),
      );
      namedIn.mockResolvedValue([
        SPOKANE,
        {
          region: {
            id: 'place:5351290',
            type: 'place',
            name: 'Moses Lake',
            state: 'WA',
          },
          names: ['Moses Lake', 'Moses Lake city'],
        },
      ]);
      const out = await service.resolve(text, TENANT, 'en', claimOk(orgNames));
      expect(out.kind).toBe(kind);
      if (kind === 'offer' && out.kind === 'offer') {
        expect(out.reason).toBe('weak_match');
      }
    });

    it('offers instead of applying when the claim failed', async () => {
      const { service, search, namedIn } = build();
      search.mockResolvedValue(
        statesResponse(10, [{ key: 'WA', doc_count: 10 }]),
      );
      namedIn.mockResolvedValue([SPOKANE]);
      const out = await service.resolve(
        'food bank spokane',
        TENANT,
        'en',
        Promise.resolve({
          wordDocs: null,
          claim: { status: 'failed', orgNames: [] },
        }),
      );
      expect(out).toMatchObject({
        kind: 'offer',
        reason: 'weak_match',
        options: [{ region: SPOKANE.region, matched_text: 'spokane' }],
      });
    });

    it('makes no call for text with no words', async () => {
      const { service, search, namedIn } = build();
      expect(await service.resolve('  ?! ', TENANT, 'en', claimOk())).toEqual({
        kind: 'none',
      });
      expect(search).not.toHaveBeenCalled();
      expect(namedIn).not.toHaveBeenCalled();
    });

    it('answers none and failed on a failure, and marks the request degraded', async () => {
      const { service, search } = build();
      search.mockRejectedValue(new Error('secret query text'));
      const { result, degraded } = await runTrackingDegraded(() =>
        service.resolve('food bank spokane', TENANT, 'en', claimOk()),
      );
      expect(result).toEqual({ kind: 'none', failed: true });
      expect(degraded).toBe(true);
    });

    it.each([
      [
        'a timed-out read',
        {
          ...statesResponse(10, [{ key: 'WA', doc_count: 10 }]),
          timed_out: true,
        },
      ],
      [
        'a failed shard',
        {
          ...statesResponse(10, [{ key: 'WA', doc_count: 10 }]),
          _shards: { failed: 1 },
        },
      ],
      [
        'no cities aggregation',
        {
          hits: { total: { value: 10, relation: 'eq' } },
          aggregations: { states: { buckets: [{ key: 'WA', doc_count: 10 }] } },
        },
      ],
      ['zero documents', statesResponse(0, [])],
      ['no state buckets', statesResponse(10, [])],
    ])(
      'answers none and failed on %s, and does not cache the states',
      async (_label, response) => {
        const { service, search, namedIn } = build();
        search.mockResolvedValue(response);
        expect(
          await service.resolve('food bank spokane', TENANT, 'en', claimOk()),
        ).toEqual({
          kind: 'none',
          failed: true,
        });
        expect(namedIn).not.toHaveBeenCalled();
        await service.resolve('food bank spokane', TENANT, 'en', claimOk());
        expect(search).toHaveBeenCalledTimes(2);
      },
    );

    it('answers none and failed when the Region lookup fails', async () => {
      const { service, search, namedIn } = build();
      search.mockResolvedValue(
        statesResponse(10, [{ key: 'WA', doc_count: 10 }]),
      );
      namedIn.mockRejectedValue(new Error('down'));
      expect(
        await service.resolve('food spokane', TENANT, 'en', claimOk()),
      ).toEqual({
        kind: 'none',
        failed: true,
      });
    });
  });
});
