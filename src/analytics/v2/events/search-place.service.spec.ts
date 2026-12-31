import { Logger } from '@nestjs/common';

import { GeocodingService } from '../../../geocoding/geocoding.service';
import { GeocodingProvider } from '../../../geocoding/dto/geocoding.dto';
import type { RegionService } from '../../../region/internal';
import {
  PLACE_GEOCODE_TIMEOUT_MS,
  SearchPlaceService,
} from './search-place.service';

const YAKIMA = {
  postcode: '98901',
  place: 'Yakima',
  county: 'Yakima County',
  county_fips: '53077',
  state_code: 'WA',
};
const NOTHING = {
  zip: null,
  city: null,
  county: null,
  countyFips: null,
  state: null,
};

/** Region summaries as the Region store gives them (`name` with the state). */
const REGIONS: Record<string, object> = {
  'county:53033': {
    id: 'county:53033',
    type: 'county',
    name: 'King County, WA',
    state: 'WA',
  },
  'place:5363000': {
    id: 'place:5363000',
    type: 'place',
    name: 'Seattle',
    state: 'WA',
  },
  'zip:98101': { id: 'zip:98101', type: 'zip', name: '98101', state: 'WA' },
};

describe('SearchPlaceService', () => {
  let reverseGeocode: jest.Mock;
  let getSummaries: jest.Mock;
  let places: SearchPlaceService;

  beforeEach(() => {
    reverseGeocode = jest.fn().mockResolvedValue([YAKIMA]);
    getSummaries = jest.fn(async (ids: string[]) =>
      ids.map((id) => REGIONS[id]),
    );
    places = new SearchPlaceService(
      { reverseGeocode } as unknown as GeocodingService,
      { getSummaries } as unknown as RegionService,
    );
    jest.spyOn(Logger.prototype, 'debug').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  describe('place', () => {
    it('coordinates: radius, the distance, a 2-decimal cell, and OpenCage for the rounded point', async () => {
      const place = await places.place({
        coords: [-120.5059, 46.6021],
        distance: 10,
      });

      expect(reverseGeocode).toHaveBeenCalledWith({
        coordinates: [-120.51, 46.6],
        locale: 'en',
        provider: GeocodingProvider.OPENCAGE,
      });
      expect(place).toEqual({
        mode: 'radius',
        distance: 10,
        cell: '46.60,-120.51',
        zip: '98901',
        city: 'Yakima',
        county: 'Yakima County',
        countyFips: '53077',
        state: 'WA',
      });
    });

    it.each([
      [[-120.5, 46.6], '46.60,-120.50'],
      [[0, 0], '0.00,0.00'],
      [[180, 90], '90.00,180.00'],
      [[-180, -90], '-90.00,-180.00'],
    ])(
      'accepts %p as cell %s; no distance stays null',
      async (coords, cell) => {
        const place = await places.place({ coords });

        expect(place).toMatchObject({ mode: 'radius', cell, distance: null });
      },
    );

    describe('region (area search): the fields of the Region, nothing geocoded', () => {
      it.each([
        [
          'a county: FIPS, state from the FIPS, name without the state',
          'county:53033',
          {
            county: 'King County',
            countyFips: '53033',
            state: 'WA',
          },
        ],
        [
          'a city: name and state, no county (a city can span counties)',
          'place:5363000',
          { city: 'Seattle', state: 'WA' },
        ],
        [
          'a ZIP: the zip and its state, no county (a ZIP can span counties)',
          'zip:98101',
          { zip: '98101', state: 'WA' },
        ],
        ['a state: its code, no lookup', 'state:WA', { state: 'WA' }],
      ])('%s', async (_name, region, fields) => {
        const place = await places.place({
          region: [region],
          coords: [-122.33, 47.61],
          distance: 5,
        });

        expect(place).toEqual({
          mode: 'region',
          distance: 5,
          cell: null,
          ...NOTHING,
          ...fields,
        });
        expect(reverseGeocode).not.toHaveBeenCalled();
      });

      it('reads a comma list as the ingest sends it, and skips the store for a state', async () => {
        expect(await places.place({ region: ' county:53033 ' })).toMatchObject({
          mode: 'region',
          countyFips: '53033',
          county: 'King County',
        });
        await places.place({ region: 'state:WA' });

        expect(getSummaries).toHaveBeenCalledTimes(1);
        expect(getSummaries).toHaveBeenCalledWith(['county:53033']);
      });

      it.each([[['county:53033', 'county:53077']], ['county:53033,state:WA']])(
        'several Regions (%p): mode region only, no store lookup',
        async (region) => {
          expect(await places.place({ region })).toEqual({
            mode: 'region',
            distance: null,
            cell: null,
            ...NOTHING,
          });
          expect(getSummaries).not.toHaveBeenCalled();
        },
      );

      it.each([['zip:abc'], ['county:5303'], ['place:' + 'x'.repeat(290)]])(
        'a malformed id (%p, the ingest takes any string): no store lookup',
        async (region) => {
          expect(await places.place({ region })).toEqual({
            mode: 'region',
            distance: null,
            cell: null,
            ...NOTHING,
          });
          expect(getSummaries).not.toHaveBeenCalled();
        },
      );

      it('a comma inside a list item is two Regions', async () => {
        expect(
          await places.place({ region: ['county:53033,county:53077'] }),
        ).toMatchObject({ mode: 'region', countyFips: null });
        expect(getSummaries).not.toHaveBeenCalled();
      });

      it('only commas and spaces: no region, no place', async () => {
        expect(await places.place({ region: ' , ' })).toBeNull();
      });

      it.each([
        ['another id', { ...REGIONS['county:53033'], id: 'county:53077' }],
        ['another type', { ...REGIONS['county:53033'], id: 'place:5363000' }],
      ])(
        'a store answer for %s is ignored; the fields of the id stay',
        async (_name, answer) => {
          getSummaries.mockResolvedValue([answer]);

          expect(
            await places.place({ region: ['place:5363000'] }),
          ).toMatchObject({ city: null, county: null, state: 'WA' });
        },
      );

      it('the state of a county or city comes from its FIPS, not the store', async () => {
        getSummaries.mockResolvedValue([
          { ...REGIONS['county:53033'], state: 'OR' },
        ]);

        expect(await places.place({ region: ['county:53033'] })).toMatchObject({
          county: 'King County',
          state: 'WA',
        });
      });

      it.each([
        ['King County', 'King County'],
        ['District of Columbia, DC', 'District of Columbia'],
        ['', null],
      ])('store name %p → county %p', async (name, county) => {
        getSummaries.mockResolvedValue([{ ...REGIONS['county:53033'], name }]);

        expect((await places.place({ region: ['county:53033'] }))?.county).toBe(
          county,
        );
      });

      it('a ZIP whose store state is empty keeps a null state', async () => {
        getSummaries.mockResolvedValue([
          { ...REGIONS['zip:98101'], state: '' },
        ]);

        expect(await places.place({ region: ['zip:98101'] })).toMatchObject({
          zip: '98101',
          state: null,
        });
      });

      it('the same id twice is one Region', async () => {
        expect(
          await places.place({ region: ['county:53033', 'county:53033'] }),
        ).toMatchObject({ countyFips: '53033', county: 'King County' });
      });

      it.each([
        ['an error', () => Promise.reject(new Error('ES down'))],
        ['an unknown Region (400)', () => Promise.reject(new Error('400'))],
      ])(
        '%s from the store: only the fields of the id',
        async (_name, impl) => {
          getSummaries.mockImplementation(impl);

          expect(await places.place({ region: ['county:53033'] })).toEqual({
            mode: 'region',
            distance: null,
            cell: null,
            ...NOTHING,
            countyFips: '53033',
            state: 'WA',
          });
          expect(
            await places.place({ region: ['place:5363000'] }),
          ).toMatchObject({ city: null, state: 'WA' });
          expect(await places.place({ region: ['zip:98101'] })).toMatchObject({
            zip: '98101',
            state: null,
          });
        },
      );

      it('a slow store is cut at the timeout', async () => {
        jest.useFakeTimers();
        getSummaries.mockReturnValue(new Promise(() => undefined));

        const pending = places.place({ region: ['county:53033'] });
        await jest.advanceTimersByTimeAsync(PLACE_GEOCODE_TIMEOUT_MS);

        expect(await pending).toMatchObject({
          countyFips: '53033',
          county: null,
        });
      });

      it('a state FIPS with no postal code leaves the state null', async () => {
        getSummaries.mockResolvedValue([]);

        expect(await places.place({ region: ['county:99001'] })).toMatchObject({
          countyFips: '99001',
          state: null,
        });
      });
    });

    it.each([
      [{}],
      [{ coords: [], region: [] }],
      [{ coords: [1, 2, 3] }],
      [{ coords: [Number.NaN, 2] }],
      [{ coords: [Number.POSITIVE_INFINITY, 0] }],
      [{ coords: [0, Number.NEGATIVE_INFINITY] }],
      [{ coords: [200, 10] }],
      [{ coords: [10, 95] }],
      [{ coords: [180.01, 0] }],
      [{ coords: [0, 90.01] }],
      [{ coords: [46.6, -120.5] }],
    ])('no usable coordinates and no region: null (%p)', async (input) => {
      expect(await places.place(input)).toBeNull();
      expect(reverseGeocode).not.toHaveBeenCalled();
    });

    it('keeps the 5-digit zip of a ZIP+4 and drops values the contract refuses', async () => {
      reverseGeocode.mockResolvedValue([
        { postcode: '98901-1234', state_code: 'Washington' },
      ]);

      expect(await places.place({ coords: [-120.5, 46.6] })).toMatchObject({
        zip: '98901',
        state: null,
      });

      reverseGeocode.mockResolvedValue([{ postcode: 'K1A 0B1' }]);
      expect((await places.place({ coords: [-120.5, 46.6] }))?.zip).toBeNull();
    });

    it('county FIPS without a county name, as OpenCage gives Oakland-style hits only sometimes', async () => {
      reverseGeocode.mockResolvedValue([
        {
          postcode: '94612',
          place: 'Oakland',
          county_fips: '06001',
          state_code: 'CA',
        },
      ]);

      expect(await places.place({ coords: [-122.27, 37.8] })).toMatchObject({
        county: null,
        countyFips: '06001',
      });
    });

    it.each([
      ['an error', () => Promise.reject(new Error('OpenCage down'))],
      ['no hit', () => Promise.resolve([])],
      ['no result', () => Promise.resolve(undefined)],
      [
        'a synchronous throw',
        () => {
          throw new Error('bad coordinates');
        },
      ],
    ])(
      '%s from geocoding: the place without zip, city, county, county FIPS and state',
      async (_name, impl) => {
        reverseGeocode.mockImplementation(impl);

        expect(await places.place({ coords: [-120.5, 46.6] })).toEqual({
          mode: 'radius',
          distance: null,
          cell: '46.60,-120.50',
          ...NOTHING,
        });
      },
    );

    it('a slow geocoding is cut at the timeout', async () => {
      jest.useFakeTimers();
      reverseGeocode.mockReturnValue(new Promise(() => undefined));

      const pending = places.place({ coords: [-120.5, 46.6] });
      await jest.advanceTimersByTimeAsync(PLACE_GEOCODE_TIMEOUT_MS);

      expect((await pending)?.zip).toBeNull();
    });
  });

  describe('userPlace', () => {
    it('zip, city, county, county FIPS and state of the point, never the point', async () => {
      expect(await places.userPlace([-122.33, 47.61])).toEqual({
        zip: '98901',
        city: 'Yakima',
        county: 'Yakima County',
        countyFips: '53077',
        state: 'WA',
      });
      expect(reverseGeocode).toHaveBeenCalledWith(
        expect.objectContaining({ coordinates: [-122.33, 47.61] }),
      );
    });

    it('San Francisco: OpenCage has neither county nor county FIPS, both stay null', async () => {
      // Live OpenCage reverse geocoding of 37.7749,-122.4194 (2026-12-22):
      // no components.county, annotations.FIPS = { state: '06' } only.
      reverseGeocode.mockResolvedValue([
        { postcode: '94102', place: 'San Francisco', state_code: 'CA' },
      ]);

      expect(await places.userPlace([-122.42, 37.77])).toEqual({
        zip: '94102',
        city: 'San Francisco',
        county: null,
        countyFips: null,
        state: 'CA',
      });
    });

    it('null when geocoding finds nothing', async () => {
      reverseGeocode.mockResolvedValue([]);

      expect(await places.userPlace([-122.33, 47.61])).toBeNull();
    });
  });
});
