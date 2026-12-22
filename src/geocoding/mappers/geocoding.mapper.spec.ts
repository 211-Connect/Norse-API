import {
  mapMapboxFeatureToGeocodeResponse,
  mapOpenCageResultToGeocodeResponse,
} from './geocoding.mapper';

describe('geocoding.mapper', () => {
  describe('mapMapboxFeatureToGeocodeResponse', () => {
    it('maps a full Mapbox feature into GeocodeResponseDto', () => {
      const feature = {
        place_name_en:
          '615 4th Avenue, Seattle, Washington 98104, United States',
        place_name: '615 4th Avenue, Seattle, Washington 98104, United States',
        center: [-122.33047, 47.60329],
        place_type: ['address'],
        bbox: [-122.331, 47.603, -122.33, 47.604],
        context: [
          { id: 'postcode.123', text_en: '98104', text: '98104' },
          { id: 'place.456', text_en: 'Seattle', text: 'Seattle' },
          { id: 'district.789', text_en: 'King County', text: 'King County' },
          { id: 'region.101', text_en: 'Washington', text: 'Washington' },
          {
            id: 'country.112',
            text_en: 'United States',
            text: 'United States',
          },
        ],
      };

      const result = mapMapboxFeatureToGeocodeResponse(feature, 'en');

      expect(result).toEqual({
        type: 'coordinates',
        address: '615 4th Avenue, Seattle, Washington 98104, United States',
        coordinates: [-122.33047, 47.60329],
        place_type: ['address'],
        bbox: [-122.331, 47.603, -122.33, 47.604],
        postcode: '98104',
        place: 'Seattle',
        district: 'King County',
        region: 'Washington',
        country: 'United States',
      });
    });

    it('handles a feature with no context', () => {
      const feature = {
        place_name: '123 Main St',
        center: [-74.006, 40.7128],
        place_type: ['address'],
      };

      const result = mapMapboxFeatureToGeocodeResponse(feature, 'en');

      expect(result).toEqual({
        type: 'coordinates',
        address: '123 Main St',
        coordinates: [-74.006, 40.7128],
        place_type: ['address'],
        bbox: undefined,
      });
    });

    it('falls back to an empty address when place_name is missing', () => {
      const feature = { center: [0, 0] };

      const result = mapMapboxFeatureToGeocodeResponse(feature, 'en');

      expect(result.address).toBe('');
    });
  });

  describe('mapOpenCageResultToGeocodeResponse', () => {
    it('maps a full OpenCage result into GeocodeResponseDto', () => {
      const result = {
        formatted:
          '399 James Street, Seattle, WA 98104, United States of America',
        geometry: { lat: 47.603096, lng: -122.33039 },
        bounds: {
          northeast: { lat: 47.603146, lng: -122.33034 },
          southwest: { lat: 47.603046, lng: -122.33044 },
        },
        components: {
          _type: 'building',
          postcode: '98104',
          city: 'Seattle',
          suburb: 'First Hill',
          state: 'Washington',
          country: 'United States of America',
        },
      };

      const mapped = mapOpenCageResultToGeocodeResponse(result);

      expect(mapped).toEqual({
        type: 'coordinates',
        address:
          '399 James Street, Seattle, WA 98104, United States of America',
        coordinates: [-122.33039, 47.603096],
        postcode: '98104',
        place: 'Seattle',
        district: 'First Hill',
        region: 'Washington',
        country: 'United States of America',
        place_type: ['building'],
        bbox: [-122.33044, 47.603046, -122.33034, 47.603146],
      });
    });

    it('falls back through place/district alternatives', () => {
      const result = {
        formatted: 'Some Village',
        geometry: { lat: 1, lng: 2 },
        components: {
          village: 'Small Village',
          county: 'Some County',
        },
      };

      const mapped = mapOpenCageResultToGeocodeResponse(result);

      expect(mapped.place).toBe('Small Village');
      expect(mapped.district).toBe('Some County');
    });

    it('prefers county over suburb and neighbourhood when both are present', () => {
      const mapped = mapOpenCageResultToGeocodeResponse({
        formatted: 'Chicago, Illinois',
        geometry: { lat: 41.8781, lng: -87.6298 },
        components: {
          suburb: 'The Loop',
          neighbourhood: 'Downtown Chicago',
          county: 'Cook County',
        },
      });

      expect(mapped.district).toBe('Cook County');
    });

    it('reads county and state code on their own, without the district fallbacks', () => {
      const mapped = mapOpenCageResultToGeocodeResponse({
        formatted: 'Yakima, Washington',
        geometry: { lat: 46.6, lng: -120.51 },
        components: {
          suburb: 'Downtown',
          county: 'Yakima County',
          state_code: 'WA',
        },
      });
      const noCounty = mapOpenCageResultToGeocodeResponse({
        formatted: 'Seattle',
        geometry: { lat: 47.6, lng: -122.33 },
        components: { suburb: 'First Hill' },
      });

      expect(mapped.county).toBe('Yakima County');
      expect(mapped.state_code).toBe('WA');
      expect(noCounty.district).toBe('First Hill');
      expect(noCounty.county).toBeUndefined();
    });

    it('reads state and county FIPS from annotations.FIPS', () => {
      // Live OpenCage reverse geocoding of 37.8044,-122.2712 (2026-12-22).
      const mapped = mapOpenCageResultToGeocodeResponse({
        formatted: 'Oakland, CA 94612, United States of America',
        geometry: { lat: 37.8044, lng: -122.2712 },
        components: {
          city: 'Oakland',
          county: 'Alameda County',
          state_code: 'CA',
        },
        annotations: { FIPS: { state: '06', county: '06001' } },
      });

      expect(mapped.county).toBe('Alameda County');
      expect(mapped.state_fips).toBe('06');
      expect(mapped.county_fips).toBe('06001');
    });

    it('county FIPS without components.county, and neither', () => {
      const fipsOnly = mapOpenCageResultToGeocodeResponse({
        formatted: 'Somewhere',
        geometry: { lat: 1, lng: 2 },
        components: { city: 'Somewhere' },
        annotations: { FIPS: { state: '53', county: '53077' } },
      });
      // Live OpenCage reverse geocoding of 37.7749,-122.4194 (2026-12-22):
      // San Francisco has no county in components and only a state FIPS.
      const sanFrancisco = mapOpenCageResultToGeocodeResponse({
        formatted: 'San Francisco, CA 94102, United States of America',
        geometry: { lat: 37.7749, lng: -122.4194 },
        components: { city: 'San Francisco', state_code: 'CA' },
        annotations: { FIPS: { state: '06' } },
      });

      expect(fipsOnly.county).toBeUndefined();
      expect(fipsOnly.county_fips).toBe('53077');
      expect(sanFrancisco.county).toBeUndefined();
      expect(sanFrancisco.state_fips).toBe('06');
      expect(sanFrancisco.county_fips).toBeUndefined();
    });

    it('handles missing components and bounds gracefully', () => {
      const result = {
        formatted: 'Unknown place',
        geometry: { lat: 1, lng: 2 },
      };

      const mapped = mapOpenCageResultToGeocodeResponse(result);

      expect(mapped).toEqual({
        type: 'coordinates',
        address: 'Unknown place',
        coordinates: [2, 1],
        postcode: undefined,
        place: undefined,
        district: undefined,
        region: undefined,
        state_fips: undefined,
        county_fips: undefined,
        country: undefined,
        place_type: undefined,
        bbox: undefined,
      });
    });
  });
});

describe('mapMapboxFeatureToGeocodeResponse state_code (area search)', () => {
  it('reads the state code from the region context', () => {
    const result = mapMapboxFeatureToGeocodeResponse(
      {
        place_name: 'Yakima, Washington, United States',
        center: [-120.5, 46.6],
        place_type: ['place'],
        context: [{ id: 'region.1', text: 'Washington', short_code: 'US-WA' }],
      },
      'en',
    );
    expect(result.state_code).toBe('WA');
    expect(result.region).toBe('Washington');
  });

  it('reads a state hit its own code', () => {
    const result = mapMapboxFeatureToGeocodeResponse(
      {
        place_name: 'Washington, United States',
        center: [-120, 48],
        place_type: ['region'],
        properties: { short_code: 'US-WA' },
      },
      'en',
    );
    expect(result.state_code).toBe('WA');
  });
});

describe('mapMapboxFeatureToGeocodeResponse name (area search)', () => {
  it("reads the hit's own name in the locale", () => {
    const result = mapMapboxFeatureToGeocodeResponse(
      {
        place_name: 'Seattle, Washington, United States',
        text: 'Seattle',
        text_es: 'Seattle',
        center: [-122.3, 47.6],
        place_type: ['place'],
      },
      'es',
    );
    expect(result.name).toBe('Seattle');
  });
});
