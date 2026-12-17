import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  ForwardGeocodeQueryDto,
  GeocodingProvider,
  ReverseGeocodeQueryDto,
} from './dto/geocoding.dto';
import { GeocodingService } from './geocoding.service';
import { IGeocodingProvider } from './providers/geocoding-provider.interface';

const dto = (query: Record<string, unknown>) =>
  plainToInstance(ForwardGeocodeQueryDto, query);

describe('ForwardGeocodeQueryDto types and proximity (ISS-1875)', () => {
  it('reads types as a comma-separated list of Mapbox place types', async () => {
    const query = dto({ address: 'Main St', types: 'address,poi' });
    expect(await validate(query)).toEqual([]);
    expect(query.types).toEqual(['address', 'poi']);
  });

  it('also reads types sent as a repeated param, as an SDK may send an array', async () => {
    const query = dto({ address: 'x', types: ['address', 'poi'] });
    expect(await validate(query)).toEqual([]);
    expect(query.types).toEqual(['address', 'poi']);
  });

  it('refuses a type Mapbox does not have', async () => {
    const errors = await validate(dto({ address: 'x', types: 'address,city' }));
    expect(errors.map((e) => e.property)).toEqual(['types']);
  });

  it('reads proximity as longitude,latitude', async () => {
    const query = dto({ address: 'x', proximity: '-78.8986,35.994' });
    expect(await validate(query)).toEqual([]);
    expect(query.proximity).toEqual([-78.8986, 35.994]);
  });

  it.each(['35.994', '-181,35', '-78.9,91', 'a,b', '-78.9,', ',35.9'])(
    'refuses proximity %s',
    async (proximity) => {
      const errors = await validate(dto({ address: 'x', proximity }));
      expect(errors.map((e) => e.property)).toEqual(['proximity']);
    },
  );
});

describe('GeocodingService.forwardGeocode (ISS-1875)', () => {
  const mapbox = { forwardGeocode: jest.fn(), reverseGeocode: jest.fn() };
  const opencage = { forwardGeocode: jest.fn(), reverseGeocode: jest.fn() };
  const store = new Map<string, unknown>();
  const cache = {
    get: jest.fn(async (k: string) => store.get(k)),
    set: jest.fn(async (k: string, v: unknown) => void store.set(k, v)),
  };
  const regionService = { regionOf: jest.fn(async () => null) };
  const service = new GeocodingService(
    {
      [GeocodingProvider.MAPBOX]: mapbox as IGeocodingProvider,
      [GeocodingProvider.OPENCAGE]: opencage as IGeocodingProvider,
    },
    cache as never,
    regionService as never,
  );

  beforeEach(() => {
    store.clear();
    jest.clearAllMocks();
    mapbox.forwardGeocode.mockResolvedValue([]);
  });

  it('keys the cache by types and proximity, so a filtered answer never serves an unfiltered one', async () => {
    await service.forwardGeocode(dto({ address: 'Main St' }));
    await service.forwardGeocode(dto({ address: 'Main St', types: 'address' }));
    await service.forwardGeocode(
      dto({ address: 'Main St', types: 'address', proximity: '-78.9,35.9' }),
    );
    await service.forwardGeocode(
      dto({ address: 'Main St', types: 'address', proximity: '-78.9,35.9' }),
    );
    expect(mapbox.forwardGeocode).toHaveBeenCalledTimes(3);
  });

  it('shares a cache entry for proximities within about 100 m, and ignores proximity for OpenCage', async () => {
    await service.forwardGeocode(
      dto({ address: 'x', proximity: '-78.89861,35.99401' }),
    );
    await service.forwardGeocode(
      dto({ address: 'x', proximity: '-78.89859,35.99399' }),
    );
    expect(mapbox.forwardGeocode).toHaveBeenCalledTimes(1);

    opencage.forwardGeocode.mockResolvedValue([]);
    await service.forwardGeocode(dto({ address: 'y', provider: 'opencage' }));
    await service.forwardGeocode(
      dto({ address: 'y', provider: 'opencage', proximity: '-78.9,35.9' }),
    );
    expect(opencage.forwardGeocode).toHaveBeenCalledTimes(1);
  });

  it('treats the same types in another order as the same query', async () => {
    await service.forwardGeocode(dto({ address: 'x', types: 'poi,address' }));
    await service.forwardGeocode(dto({ address: 'x', types: 'address,poi' }));
    expect(mapbox.forwardGeocode).toHaveBeenCalledTimes(1);
  });

  it('refuses types for OpenCage, whose vocabulary differs, with 400', async () => {
    await expect(
      service.forwardGeocode(
        dto({ address: 'x', provider: 'opencage', types: 'address' }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(opencage.forwardGeocode).not.toHaveBeenCalled();
  });

  it('bypasses reverse-geocode entries cached before the output mapping changed', async () => {
    store.set('geocode:reverse:opencage:-87.6298,41.8781:en', [
      {
        type: 'coordinates',
        postcode: '60601',
        place: 'Chicago',
        district: 'Near West Side',
      },
    ]);
    opencage.reverseGeocode.mockResolvedValue([
      {
        type: 'coordinates',
        postcode: '60601',
        place: 'Chicago',
        district: 'Cook County',
      },
    ]);

    const result = await service.reverseGeocode(
      plainToInstance(ReverseGeocodeQueryDto, {
        coordinates: '-87.6298,41.8781',
        provider: 'opencage',
      }),
    );

    expect(opencage.reverseGeocode).toHaveBeenCalledTimes(1);
    expect(result[0].district).toBe('Cook County');
  });
});

describe('GeocodingService.forwardGeocode region_id (area search)', () => {
  const mapbox = { forwardGeocode: jest.fn(), reverseGeocode: jest.fn() };
  const opencage = { forwardGeocode: jest.fn(), reverseGeocode: jest.fn() };
  const store = new Map<string, unknown>();
  const cache = {
    get: jest.fn(async (k: string) => store.get(k)),
    set: jest.fn(async (k: string, v: unknown) => void store.set(k, v)),
  };
  const regionService = { regionOf: jest.fn() };
  const service = new GeocodingService(
    {
      [GeocodingProvider.MAPBOX]: mapbox as IGeocodingProvider,
      [GeocodingProvider.OPENCAGE]: opencage as IGeocodingProvider,
    },
    cache as never,
    regionService as never,
  );
  const hit = (place_type: string[]) => ({
    type: 'coordinates',
    address: 'x',
    coordinates: [-120.5, 46.6],
    place_type,
  });

  beforeEach(() => {
    store.clear();
    jest.clearAllMocks();
  });

  it('adds the Region id to each Mapbox hit, null for points, and caches it', async () => {
    mapbox.forwardGeocode.mockResolvedValue([hit(['place']), hit(['address'])]);
    regionService.regionOf
      .mockResolvedValueOnce({ id: 'county:53077' })
      .mockResolvedValueOnce(null);

    await service.forwardGeocode(dto({ address: 'Yakima' }));
    const results = await service.forwardGeocode(dto({ address: 'Yakima' }));

    expect(results.map((r) => r.region_id)).toEqual(['county:53077', null]);
    expect(regionService.regionOf).toHaveBeenCalledTimes(2);
  });

  it('leaves a hit a point when the Region lookup fails', async () => {
    mapbox.forwardGeocode.mockResolvedValue([hit(['place'])]);
    regionService.regionOf.mockRejectedValue(new Error('es down'));

    const [result] = await service.forwardGeocode(dto({ address: 'Yakima' }));

    expect(result.region_id).toBeNull();
  });

  it('does not cache a reply when a Region lookup failed', async () => {
    mapbox.forwardGeocode.mockResolvedValue([hit(['place'])]);
    regionService.regionOf.mockRejectedValue(new Error('es down'));

    await service.forwardGeocode(dto({ address: 'Seattle' }));
    await service.forwardGeocode(dto({ address: 'Seattle' }));

    expect(regionService.regionOf).toHaveBeenCalledTimes(2);
    expect(cache.set).not.toHaveBeenCalled();
  });

  it('still caches a null region that came without an error', async () => {
    mapbox.forwardGeocode.mockResolvedValue([hit(['address'])]);
    regionService.regionOf.mockResolvedValue(null);

    await service.forwardGeocode(dto({ address: '400 Broad St' }));
    await service.forwardGeocode(dto({ address: '400 Broad St' }));

    expect(mapbox.forwardGeocode).toHaveBeenCalledTimes(1);
  });

  it('a failed lookup does not poison the next call', async () => {
    mapbox.forwardGeocode.mockImplementation(async () => [hit(['place'])]);
    regionService.regionOf
      .mockRejectedValueOnce(new Error('es down'))
      .mockResolvedValueOnce({ id: 'place:5363000' });

    const [first] = await service.forwardGeocode(dto({ address: 'Seattle' }));
    const [second] = await service.forwardGeocode(dto({ address: 'Seattle' }));

    expect(first.region_id).toBeNull();
    expect(second.region_id).toBe('place:5363000');
  });

  it('does not read a forward entry cached under the earlier key version', async () => {
    store.set('geocode:forward:v2:mapbox:Seattle:en:5::', [
      { ...hit(['place']), region_id: null },
    ]);
    mapbox.forwardGeocode.mockResolvedValue([hit(['place'])]);
    regionService.regionOf.mockResolvedValue({ id: 'place:5363000' });

    const [result] = await service.forwardGeocode(dto({ address: 'Seattle' }));

    expect(mapbox.forwardGeocode).toHaveBeenCalledTimes(1);
    expect(result.region_id).toBe('place:5363000');
  });

  it('does not resolve OpenCage hits', async () => {
    opencage.forwardGeocode.mockResolvedValue([hit(['city'])]);

    const [result] = await service.forwardGeocode(
      dto({ address: 'Yakima', provider: 'opencage' }),
    );

    expect(regionService.regionOf).not.toHaveBeenCalled();
    expect(result.region_id).toBeUndefined();
  });
});
