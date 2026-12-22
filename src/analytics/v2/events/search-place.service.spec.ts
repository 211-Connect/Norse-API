import { Logger } from '@nestjs/common';

import { GeocodingService } from '../../../geocoding/geocoding.service';
import { GeocodingProvider } from '../../../geocoding/dto/geocoding.dto';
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

describe('SearchPlaceService', () => {
  let reverseGeocode: jest.Mock;
  let places: SearchPlaceService;

  beforeEach(() => {
    reverseGeocode = jest.fn().mockResolvedValue([YAKIMA]);
    places = new SearchPlaceService({
      reverseGeocode,
    } as unknown as GeocodingService);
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

    it('a region: mode region, nothing geocoded', async () => {
      const place = await places.place({
        region: ['county:53077'],
        coords: [-120.5, 46.6],
        distance: 5,
      });

      expect(place).toEqual({
        mode: 'region',
        distance: 5,
        cell: null,
        ...NOTHING,
      });
      expect(reverseGeocode).not.toHaveBeenCalled();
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
