import { ElasticsearchService } from '@nestjs/elasticsearch';
import { GeocodingService } from 'src/geocoding/geocoding.service';
import { RegionService } from 'src/region/internal';
import { MetricsService } from 'src/metrics/metrics.service';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { runTrackingDegraded } from 'src/common/degraded/degraded-scope';
import type { EarlyTownSignals } from 'src/search/hybrid-search.service';
import type { AddressHit } from './street';
import {
  GEOCODE_TIMEOUT_MS,
  TypedTownService,
  type ChosenPlace,
} from './typed-town.service';

const signalsOf = (
  wordDocs: Record<string, number> | null = { spokane: 500, jobs: 800 },
): Promise<EarlyTownSignals> => Promise.resolve({ wordDocs });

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

function build(memory?: Map<string, unknown>) {
  const search = jest.fn();
  const existsAlias = jest.fn().mockResolvedValue(false);
  const namedIn = jest.fn().mockResolvedValue([]);
  const findSummaries = jest.fn().mockResolvedValue(new Map());
  const addressesOf = jest.fn().mockResolvedValue([]);
  const service = new TypedTownService(
    { search, indices: { existsAlias } } as unknown as ElasticsearchService,
    {
      getOrSet: async (key: string, compute: () => Promise<unknown>) => {
        if (memory?.has(key)) return memory.get(key);
        const value = await compute();
        memory?.set(key, value);
        return value;
      },
    } as unknown as RequestCacheService,
    {
      observeDownstream: (
        _a: string,
        _b: string,
        run: () => Promise<unknown>,
      ) => run(),
    } as unknown as MetricsService,
    { namedIn, findSummaries } as unknown as RegionService,
    { addressesOf } as unknown as GeocodingService,
  );
  return {
    service,
    search,
    existsAlias,
    namedIn,
    findSummaries,
    addressesOf,
  };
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

    it('trims a state stored with a trailing space and sums its variants', async () => {
      const { service, search } = build();
      search.mockResolvedValue(
        statesResponse(1000, [
          { key: 'AZ ', doc_count: 600 },
          { key: 'AZ', doc_count: 395 },
          { key: 'NM ', doc_count: 5 },
        ]),
      );
      expect((await service.tenantPlaces(TENANT, 'en')).states).toEqual(['AZ']);
    });

    it('drops a state key that is empty after the trim', async () => {
      const { service, search } = build();
      search.mockResolvedValue(
        statesResponse(1000, [
          { key: ' ', doc_count: 50 },
          { key: 'AZ ', doc_count: 900 },
        ]),
      );
      expect((await service.tenantPlaces(TENANT, 'en')).states).toEqual(['AZ']);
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
        statesResponse(
          10,
          [{ key: 'WA', doc_count: 10 }],
          [{ key: 'Spokane', doc_count: 9 }],
        ),
      );
      namedIn.mockResolvedValue([SPOKANE]);

      const out = await service.resolve(
        'Food bank Spokane',
        TENANT,
        'en',
        signalsOf({ spokane: 10 }),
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

    it('offers instead of applying when the word counts are missing', async () => {
      const { service, search, namedIn } = build();
      search.mockResolvedValue(
        statesResponse(
          10,
          [{ key: 'WA', doc_count: 10 }],
          [{ key: 'Spokane', doc_count: 9 }],
        ),
      );
      namedIn.mockResolvedValue([SPOKANE]);
      const out = await service.resolve(
        'food bank spokane',
        TENANT,
        'en',
        signalsOf(null),
      );
      expect(out).toMatchObject({
        kind: 'offer',
        reason: 'weak_match',
        options: [{ region: SPOKANE.region, matched_text: 'spokane' }],
      });
    });

    it('applies when the word counts are present and the city share is sure', async () => {
      const { service, search, namedIn } = build();
      search.mockResolvedValue(
        statesResponse(
          10,
          [{ key: 'WA', doc_count: 10 }],
          [{ key: 'Spokane', doc_count: 9 }],
        ),
      );
      namedIn.mockResolvedValue([SPOKANE]);
      const out = await service.resolve(
        'food bank spokane',
        TENANT,
        'en',
        signalsOf({ spokane: 10, food: 100, bank: 100 }),
      );
      expect(out).toMatchObject({ kind: 'apply', matched_text: 'spokane' });
    });

    it('makes no call for text with no words', async () => {
      const { service, search, namedIn } = build();
      expect(await service.resolve('  ?! ', TENANT, 'en', signalsOf())).toEqual(
        {
          kind: 'none',
        },
      );
      expect(search).not.toHaveBeenCalled();
      expect(namedIn).not.toHaveBeenCalled();
    });

    it('answers none and failed on a failure, and marks the request degraded', async () => {
      const { service, search } = build();
      search.mockRejectedValue(new Error('secret query text'));
      const { result, degraded } = await runTrackingDegraded(() =>
        service.resolve('food bank spokane', TENANT, 'en', signalsOf()),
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
          await service.resolve('food bank spokane', TENANT, 'en', signalsOf()),
        ).toEqual({
          kind: 'none',
          failed: true,
        });
        expect(namedIn).not.toHaveBeenCalled();
        await service.resolve('food bank spokane', TENANT, 'en', signalsOf());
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
        await service.resolve('food spokane', TENANT, 'en', signalsOf()),
      ).toEqual({
        kind: 'none',
        failed: true,
      });
    });

    describe('namedIn cache', () => {
      const namedKeys = (memory: Map<string, unknown>) =>
        [...memory.keys()].filter((key) =>
          key.startsWith('typed-town:named-in:'),
        );

      const places = () =>
        statesResponse(
          10,
          [{ key: 'WA', doc_count: 10 }],
          [{ key: 'Spokane', doc_count: 9 }],
        );

      it('reads the Region index once for the same text', async () => {
        const memory = new Map<string, unknown>();
        const { service, search, namedIn } = build(memory);
        search.mockResolvedValue(places());
        namedIn.mockResolvedValue([SPOKANE]);
        await service.resolve('food spokane', TENANT, 'en', signalsOf());
        await service.resolve('food spokane', TENANT, 'en', signalsOf());
        expect(namedIn).toHaveBeenCalledTimes(1);
      });

      it('keys on the name slices, so other text reads again', async () => {
        const memory = new Map<string, unknown>();
        const { service, search, namedIn } = build(memory);
        search.mockResolvedValue(places());
        await service.resolve('food spokane', TENANT, 'en', signalsOf());
        await service.resolve('jobs spokane', TENANT, 'en', signalsOf());
        expect(namedIn).toHaveBeenCalledTimes(2);
        expect(namedKeys(memory)).toHaveLength(2);
      });

      it('does not share a key between different state sets', async () => {
        const memory = new Map<string, unknown>();
        const first = build(memory);
        first.search.mockResolvedValue(places());
        await first.service.resolve('food spokane', TENANT, 'en', signalsOf());
        const second = build(memory);
        second.search.mockResolvedValue(
          statesResponse(
            10,
            [
              { key: 'WA', doc_count: 5 },
              { key: 'OR', doc_count: 5 },
            ],
            [{ key: 'Spokane', doc_count: 9 }],
          ),
        );
        await second.service.resolve('food spokane', TENANT, 'en', signalsOf());
        expect(second.namedIn).toHaveBeenCalledTimes(1);
      });

      it('does not cache a failed lookup', async () => {
        const memory = new Map<string, unknown>();
        const { service, search, namedIn } = build(memory);
        search.mockResolvedValue(places());
        namedIn.mockRejectedValueOnce(new Error('down'));
        await service.resolve('food spokane', TENANT, 'en', signalsOf());
        namedIn.mockResolvedValue([SPOKANE]);
        await service.resolve('food spokane', TENANT, 'en', signalsOf());
        expect(namedIn).toHaveBeenCalledTimes(2);
        expect(namedKeys(memory)).toHaveLength(1);
      });
    });
  });

  describe('begin: quick and places', () => {
    const withSpokane = (cities = [{ key: 'Spokane', doc_count: 9 }]) => {
      const built = build();
      built.search.mockResolvedValue(
        statesResponse(10, [{ key: 'WA', doc_count: 10 }], cities),
      );
      built.namedIn.mockResolvedValue([SPOKANE]);
      return built;
    };

    it('names the town before the early retrieval counts arrive, with one Region lookup', async () => {
      const { service, namedIn } = withSpokane();
      const run = service.begin(
        'food in spokane',
        TENANT,
        'en',
        new Promise<EarlyTownSignals>(() => undefined),
      );
      expect(await run.quick).toEqual([
        { matched_text: 'spokane', state: 'WA', sure: true },
      ]);
      expect(namedIn).toHaveBeenCalledTimes(1);
    });

    it('shares the lookup with the outcome', async () => {
      const { service, namedIn } = withSpokane();
      const run = service.begin(
        'food in spokane',
        TENANT,
        'en',
        signalsOf({ spokane: 10 }),
      );
      await run.quick;
      expect(await run.outcome).toMatchObject({ kind: 'apply' });
      expect(namedIn).toHaveBeenCalledTimes(1);
    });

    it('names no town when the tenant has no service in it', async () => {
      const { service } = withSpokane([]);
      const run = service.begin('food in spokane', TENANT, 'en', signalsOf());
      expect(await run.quick).toEqual([]);
    });

    it('names no town when no Region matches', async () => {
      const { service, namedIn } = withSpokane();
      namedIn.mockResolvedValue([]);
      const run = service.begin('food pantry', TENANT, 'en', signalsOf());
      expect(await run.quick).toEqual([]);
    });

    it('answers no places on a failed lookup, and the outcome says failed', async () => {
      const { service, search } = build();
      search.mockRejectedValue(new Error('down'));
      const run = service.begin('food in spokane', TENANT, 'en', signalsOf());
      expect(await run.quick).toEqual([]);
      expect(await run.places).toEqual([]);
      expect(await run.outcome).toEqual({ kind: 'none', failed: true });
    });

    it('answers none for a text with no words', async () => {
      const { service } = build();
      const run = service.begin('  ?! ', TENANT, 'en', signalsOf());
      expect(await run.quick).toEqual([]);
      expect(await run.places).toEqual([]);
      expect(await run.outcome).toEqual({ kind: 'none' });
    });

    it('confirms the real town and leaves the common word that is also a town', async () => {
      const { service, namedIn } = withSpokane([
        { key: 'Spokane', doc_count: 900 },
        { key: 'Home', doc_count: 1 },
      ]);
      namedIn.mockResolvedValue([
        SPOKANE,
        {
          region: { ...SPOKANE.region, id: 'place:5300002', name: 'Home' },
          names: ['Home'],
        },
      ]);
      const run = service.begin(
        'he hits me at home in spokane',
        TENANT,
        'en',
        signalsOf({ spokane: 100, home: 1839 }),
      );
      expect((await run.quick).map((p) => p.matched_text)).toEqual([
        'home',
        'spokane',
      ]);
      expect(await run.places).toEqual([
        { matched_text: 'spokane', state: 'WA', sure: true },
      ]);
      expect(namedIn).toHaveBeenCalledTimes(1);
    });
  });
  describe('a misspelled town', () => {
    const CITY_DOCS: Record<string, number> = {
      Seattle: 9000,
      Spokane: 4000,
      Tacoma: 3000,
      Yakima: 1500,
      Vancouver: 2000,
      Bellingham: 1200,
      Everett: 1800,
      Olympia: 1600,
      Kent: 700,
      Grant: 3,
      Sumner: 80,
      Ellensburg: 200,
      'Walla Walla': 600,
      Clarkston: 90,
      Stanwood: 80,
      Starbuck: 3,
      Seatle: 1,
    };

    const misspelled = async (
      text: string,
      wordDocs: Record<string, number> | null,
    ) => {
      const { service, search, namedIn } = build();
      search.mockResolvedValue(
        statesResponse(
          20000,
          [{ key: 'WA', doc_count: 20000 }],
          Object.entries(CITY_DOCS).map(([key, doc_count]) => ({
            key,
            doc_count,
          })),
        ),
      );
      namedIn.mockImplementation(({ names }: { names: string[] }) =>
        Promise.resolve(
          Object.keys(CITY_DOCS)
            .filter((town) => town !== 'Seatle')
            .filter((town) => names.includes(town.toLowerCase()))
            .map((town) => ({
              region: {
                id: `place:${town}`,
                type: 'place',
                name: town,
                state: 'WA',
              },
              names: [town],
            })),
        ),
      );
      return service.resolve(text, TENANT, 'en', signalsOf(wordDocs));
    };

    it.each([
      ['rent payment seatle', 'seatle', 'Seattle'],
      ['rent payment seattel', 'seattel', 'Seattle'],
      ['rent payment seattl', 'seattl', 'Seattle'],
      ['food tacma', 'tacma', 'Tacoma'],
      ['food spokne', 'spokne', 'Spokane'],
      ['food spokan', 'spokan', 'Spokane'],
      ['food yakma', 'yakma', 'Yakima'],
      ['food bellingam', 'bellingam', 'Bellingham'],
      ['food vancover', 'vancover', 'Vancouver'],
      ['food evrett', 'evrett', 'Everett'],
      ['shelter walla wala', 'walla wala', 'Walla Walla'],
    ])('offers the town for "%s"', async (text, typed, town) => {
      const out = await misspelled(text, {
        rent: 900,
        payment: 700,
        food: 5000,
        shelter: 800,
        walla: 600,
        wala: 0,
        [typed]: 0,
      });

      expect(out).toMatchObject({
        kind: 'offer',
        reason: 'weak_match',
        options: [{ matched_text: typed, region: { name: town } }],
      });
      expect(out.kind === 'offer' && out.options).toHaveLength(1);
    });

    it.each([
      ['grants for single parents', { grants: 400, single: 90, parents: 700 }],
      ['summer camp for kids', { summer: 2000, camp: 500, kids: 1500 }],
      ['rent assistance', { rent: 900, assistance: 6000 }],
      ['food bank', { food: 5000, bank: 900 }],
      ['utility bill help', { utility: 800, bill: 300 }],
      ['dental care for seniors', { dental: 500, care: 7000, seniors: 2000 }],
      ['bus passes', { bus: 300, passes: 100 }],
      ['mental health counseling', { mental: 3000, health: 6000 }],
      ['child care', { child: 2000, care: 7000 }],
      ['diapers', { diapers: 90 }],
      ['legal aid for eviction', { legal: 900, aid: 800, eviction: 300 }],
      ['job training', { job: 700, training: 2000 }],
      ['domestic violence shelter', { domestic: 600, violence: 700 }],
      ['free clothing', { free: 4000, clothing: 600 }],
      ['veterans housing', { veterans: 900, housing: 3000 }],
      ['wheelchair ramp', { wheelchair: 60, ramp: 20 }],
      ['drug treatment', { drug: 800, treatment: 1500 }],
      ['tax preparation', { tax: 200, preparation: 100 }],
      ['senior center', { senior: 2000, center: 8000 }],
      ['rent kent', { rent: 900, kent: 700 }],
    ])('offers nothing for "%s"', async (text, wordDocs) => {
      const out = await misspelled(text, wordDocs);

      expect(out.kind === 'offer' && out.reason).not.toBe('weak_match');
    });

    it('offers no town that only a few services are in', async () => {
      expect(
        await misspelled('coffee near starbucks', {
          coffee: 50,
          starbucks: 0,
        }),
      ).toEqual({ kind: 'none' });
    });

    it('offers nothing when two towns are misspelled', async () => {
      expect(
        await misspelled('from seatle to tacma', { seatle: 0, tacma: 0 }),
      ).toEqual({ kind: 'none' });
    });

    it('offers nothing without word counts', async () => {
      expect(await misspelled('food seatle', null)).toEqual({ kind: 'none' });
    });
  });

  describe('begin: a typed street address', () => {
    const USES: Record<string, [number, number]> = {
      broad: [2601, 3695],
      monroe: [900, 700],
      st: [30806, 19501],
      n: [23261, 1459],
      food: [7, 79741],
      housing: [21, 46852],
      '400': [900, 200],
    };
    const MONROE = {
      region: {
        id: 'place:5347245',
        type: 'place',
        name: 'Monroe',
        state: 'WA',
      },
      names: ['Monroe'],
    };
    const hit = (street: string, place = 'Spokane'): AddressHit => ({
      address: `${street}, ${place}, Washington 99201, United States`,
      coordinates: [-117.41, 47.65],
      place_type: ['address'],
      place,
      state_code: 'WA',
    });
    const point = (name: string) => ({
      id: '',
      type: 'address',
      name,
      state: 'WA',
      centroid: { lat: 47.65, lng: -117.41 },
    });
    const countsOf = (words: { filters: { filters: object } }) => ({
      aggregations: {
        words: {
          buckets: Object.fromEntries(
            Object.keys(words.filters.filters).map((key) => {
              const [kind, word] = key.split(':');
              const [address, text] = USES[word] ?? [0, 0];
              return [key, { doc_count: kind === 'address' ? address : text }];
            }),
          ),
        },
      },
    });
    const outcomeOf = async (
      text: string,
      {
        hits = [],
        chosen,
        counts,
        geocode,
        memory,
        chosenRegions = [],
      }: {
        hits?: AddressHit[];
        chosen?: ChosenPlace;
        counts?: () => Promise<unknown>;
        geocode?: () => Promise<unknown>;
        memory?: Map<string, unknown>;
        chosenRegions?: (typeof SPOKANE)['region'][];
      } = {},
    ) => {
      const built = build(memory);
      built.search.mockImplementation(
        ({ query, aggs }: { query?: object; aggs: never }) => {
          if (!query) {
            return counts
              ? counts()
              : Promise.resolve(countsOf(aggs['words' as never]));
          }
          return Promise.resolve(
            statesResponse(
              10,
              [{ key: 'WA', doc_count: 10 }],
              [
                { key: 'Spokane', doc_count: 9 },
                { key: 'Monroe', doc_count: 9 },
              ],
            ),
          );
        },
      );
      built.namedIn.mockResolvedValue([SPOKANE, MONROE]);
      built.findSummaries.mockResolvedValue(
        new Map(chosenRegions.map((region) => [region.id, region])),
      );
      built.addressesOf.mockImplementation(
        geocode ?? (() => Promise.resolve(hits)),
      );
      const { result, degraded } = await runTrackingDegraded(
        () =>
          built.service.begin(
            text,
            TENANT,
            'en',
            signalsOf({ spokane: 10, monroe: 10 }),
            chosen,
          ).outcome,
      );
      return { result, degraded, ...built };
    };

    it('is the place when the geocoder is sure', async () => {
      const { result, addressesOf } = await outcomeOf(
        'food 400 Broad St, Spokane WA',
        { hits: [hit('400 Broad Street')] },
      );
      expect(result).toEqual({
        kind: 'apply',
        region: point('400 Broad Street, Spokane'),
        matched_text: '400 broad st spokane',
        address: { from: 1, to: 5 },
      });
      expect(addressesOf).toHaveBeenCalledWith(
        '400 broad st, Spokane, WA',
        undefined,
        'en',
      );
    });

    it('sends the geocoder no word beside the address', async () => {
      const { addressesOf } = await outcomeOf('food 400 Broad St Spokane');
      expect(JSON.stringify(addressesOf.mock.calls)).not.toContain('food');
    });

    it('reads a street that is named like a town', async () => {
      const { result } = await outcomeOf('food 400 N Monroe St Spokane', {
        hits: [hit('400 North Monroe Street')],
      });
      expect(result).toMatchObject({
        kind: 'apply',
        region: { name: '400 North Monroe Street, Spokane' },
      });
    });

    it('keeps the town and offers the street when the house is not found', async () => {
      const { result } = await outcomeOf('food 400 Broad St Spokane', {
        hits: [hit('Broad Street')],
      });
      expect(result).toMatchObject({
        kind: 'apply',
        region: { id: 'place:5367000' },
        offers: [{ region: point('Broad Street, Spokane') }],
        address: { from: 1, to: 5 },
      });
    });

    it.each([
      ['another town', [hit('400 Broad Street', 'Seattle')]],
      ['nothing', []],
    ])('keeps the town when the geocoder finds %s', async (_name, hits) => {
      const { result } = await outcomeOf('food 400 Broad St Spokane', { hits });
      expect(result).toEqual({
        kind: 'apply',
        region: SPOKANE.region,
        matched_text: 'spokane',
        address: { from: 1, to: 5 },
      });
    });

    it.each([
      ['fails', () => Promise.reject(new Error('down'))],
      ['is slow', () => new Promise(() => undefined)],
    ])('keeps the town when the geocoder %s', async (_name, geocode) => {
      jest.useFakeTimers({ doNotFake: ['Date'] });
      const pending = outcomeOf('food 400 Broad St Spokane', { geocode });
      await jest.advanceTimersByTimeAsync(GEOCODE_TIMEOUT_MS);
      const { result, degraded } = await pending;
      jest.useRealTimers();
      expect(result).toMatchObject({ kind: 'apply', matched_text: 'spokane' });
      expect(result).not.toHaveProperty('failed');
      expect(degraded).toBe(true);
    });

    it.each([
      ['fails', () => Promise.reject(new Error('down'))],
      [
        'is partial',
        () => Promise.resolve({ aggregations: {}, timed_out: true }),
      ],
    ])('keeps the town when the word count %s', async (_name, counts) => {
      const { result, degraded, addressesOf } = await outcomeOf(
        'food 400 Broad St Spokane',
        { counts },
      );
      expect(result).toMatchObject({ kind: 'apply', matched_text: 'spokane' });
      expect(result).not.toHaveProperty('address');
      expect(addressesOf).not.toHaveBeenCalled();
      expect(degraded).toBe(true);
    });

    it('looks a street alone up in the chosen region', async () => {
      const { result, addressesOf } = await outcomeOf('food Broad St', {
        hits: [hit('Broad Street')],
        chosen: { region: ['place:5367000'] },
        chosenRegions: [SPOKANE.region],
      });
      expect(result).toMatchObject({
        kind: 'apply',
        region: { type: 'address', name: 'Broad Street, Spokane' },
        matched_text: 'broad st',
      });
      expect(addressesOf.mock.calls[0][0]).toBe('broad st, Spokane, WA');
    });

    it.each<[string, [number, number], string]>([
      ['near', [-117.42, 47.66], 'apply'],
      ['far from', [-120.5, 46.6], 'none'],
    ])(
      'looks a street alone up %s the chosen point',
      async (_n, coords, kind) => {
        const { result, addressesOf } = await outcomeOf('food Broad St', {
          hits: [hit('Broad Street')],
          chosen: { coords },
        });
        expect(result.kind).toBe(kind);
        expect(addressesOf.mock.calls[0]).toEqual(['broad st', coords, 'en']);
      },
    );

    it.each([
      ['no place at all', 'food 400 Broad St', {}],
      ['no street word', 'section 8 housing Spokane', {}],
      ['a street the words only start with', 'Broad St food Spokane', {}],
    ])('asks no geocoder with %s', async (_name, text, options) => {
      const { addressesOf } = await outcomeOf(text, options);
      expect(addressesOf).not.toHaveBeenCalled();
    });

    it('keeps no readable address in the cache', async () => {
      const memory = new Map<string, unknown>();
      await outcomeOf('food 400 Broad St Spokane', {
        memory,
        hits: [hit('400 Broad Street')],
      });
      expect([...memory.keys()].join()).not.toContain('broad');
      expect(JSON.stringify([...memory.values()])).not.toContain(
        'Broad Street',
      );
    });
  });
});
