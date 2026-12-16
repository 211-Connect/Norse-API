import { ClassConstructor, plainToInstance } from 'class-transformer';
import { ValidationError, validateSync } from 'class-validator';
import { ResourceFetchEventDto } from './dto/resource-fetch-event.dto';
import {
  SearchFromApiEventDto,
  SearchFromCacheEventDto,
} from './dto/search-event.dto';
import { NeedStateDto } from './dto/search-parts.dto';

/** The design's example payloads, completed with the fields its shortened examples leave out. */
const FIXTURES: Record<string, Record<string, unknown>> = {
  'resource_fetch.website': {
    event: 'resource_fetch',
    eventId: '01a2ee40-0ebc-7334-9adc-f7fd3f53dd93',
    eventVersion: 1,
    ts: '2027-01-07T03:43:58.402Z',
    requestId: '01a2ee40-0ebc-7334-9adc-f7fd3f53dd93',
    searchId: '01a2ee3e-39fc-7a6e-9463-90181c53a2c2',
    rank: 3,
    sessionId: '9c1e4b7a2f3d4e8b9a1c6d5e0f7a2b3c',
    tenantId: 'bad518d2-c4f3-4e41-9692-17b48f2f384e',
    consumerId: 'norse-web',
    surface: 'website',
    serviceAtLocationId: 'sal-8821',
    outcome: 'found',
  },
  'search.norse-cache': {
    event: 'search',
    eventId: '01a2ee42-cddc-7dde-a1dd-0ba00ab4946b',
    eventVersion: 1,
    ts: '2027-01-07T04:02:11.904Z',
    searchId: '01a2ee42-cddc-7dde-a1dd-0ba00ab4946b',
    sessionId: '7b20e1d94c5a4f0e8d3b2a1c9e8f7d6a',
    tenantId: 'bad518d2-c4f3-4e41-9692-17b48f2f384e',
    consumerId: 'norse-web',
    surface: 'website',
    servedFrom: 'norse_cache',
    resultsFromSearchId: '01a2ee3d-4f9c-7b65-86e8-a67220e5cf56',
    page: 1,
    limit: 25,
    userPlace: {
      zip: '98903',
      county: 'Yakima',
      countyFips: '53077',
      state: 'WA',
    },
    utmSource: null,
  },
  'search.partner-api': {
    event: 'search',
    eventId: '01a2ee41-e37c-79c0-9a44-f1dbf5b7bb69',
    eventVersion: 1,
    ts: '2027-01-08T16:20:44.051Z',
    requestId: '01a2ee41-e37c-79c0-9a44-f1dbf5b7bb69',
    searchId: '01a2ee41-e37c-79c0-9a44-f1dbf5b7bb69',
    sessionId: null,
    tenantId: 'bad518d2-c4f3-4e41-9692-17b48f2f384e',
    consumerId: 'org-care-coord-app',
    surface: 'api',
    apiVersion: 'v2',
    query: null,
    locale: 'es',
    limitedLocale: false,
    request: {
      needs: ['N-FOD-04'],
      passedNeeds: [],
      urgency: 'U-3',
    },
    needs: [
      {
        code: 'N-FOD-04',
        state: 'use',
        source: 'caller',
      },
    ],
    urgency: {
      value: 'U-3',
      source: 'caller',
      state: 'use',
    },
    questions: [],
    place: {
      zip: '99166',
      countyFips: '53019',
    },
    page: 1,
    limit: 25,
    resultCount: 2,
    weakMatch: true,
    results: [],
    userPlace: null,
    botVerdict: null,
    servedFrom: 'norse_api',
  },
  'search.website-v1': {
    event: 'search',
    eventId: '01a2ee40-f91c-7d63-8c38-f4f3f8d246d1',
    eventVersion: 1,
    ts: '2027-01-07T14:10:02.310Z',
    requestId: '01a2ee40-f91c-7d63-8c38-f4f3f8d246d1',
    searchId: '01a2ee40-f91c-7d63-8c38-f4f3f8d246d1',
    sessionId: 'e5a0c9…',
    tenantId: '7e2d9c40-1b6a-4f3e-8a21-3c5d7e9f0b12',
    consumerId: 'norse-web',
    surface: 'website',
    apiVersion: 'v1',
    engine: 'classic',
    query: 'food pantry open saturday',
    locale: 'en',
    limitedLocale: null,
    request: null,
    needs: [],
    urgency: null,
    questions: [],
    place: {
      zip: '07102',
      countyFips: '34013',
    },
    userPlace: null,
    page: 1,
    limit: 25,
    resultCount: 37,
    weakMatch: null,
    results: [],
    servedFrom: 'norse_api',
  },
  'search.website-v2-answered-questions': {
    event: 'search',
    eventId: '01a2ee3e-39fc-7a6e-9463-90181c53a2c2',
    eventVersion: 1,
    ts: '2027-01-07T03:42:32.540Z',
    requestId: '01a2ee3e-39fc-7a6e-9463-90181c53a2c2',
    searchId: '01a2ee3e-39fc-7a6e-9463-90181c53a2c2',
    parentRequestId: '01a2ee3d-4f9c-7b65-86e8-a67220e5cf56',
    refinementType: 'answered_questions',
    sessionId: '9c1e4b7a2f3d4e8b9a1c6d5e0f7a2b3c',
    tenantId: 'bad518d2-c4f3-4e41-9692-17b48f2f384e',
    consumerId: 'norse-web',
    surface: 'website',
    widgetId: null,
    websiteId: '3c1f9a2b-4d5e-4f60-8a7b-9c0d1e2f3a4b',
    utmSource: 'yakima-health-district',
    referrerHost: 'www.google.com',
    apiVersion: 'v2',
    engine: 'v2',
    modelVersion: 'm-2026.11',
    rulesVersion: 'r-14',
    queryType: 'text',
    query: 'we got a shut off notice for the 28th and the kids havent eaten',
    locale: 'en',
    limitedLocale: false,
    request: {
      needs: ['N-HOU-05', 'N-FOD-01'],
      passedNeeds: ['N-MON-01'],
      urgency: 'U-1',
    },
    needs: [
      {
        code: 'N-HOU-05',
        state: 'use',
        source: 'caller',
      },
      {
        code: 'N-FOD-01',
        state: 'use',
        source: 'caller',
      },
    ],
    urgency: {
      value: 'U-1',
      source: 'caller',
      state: 'use',
    },
    questions: [],
    place: {
      mode: 'radius',
      distance: 10,
      zip: '98901',
      city: 'Yakima',
      county: 'Yakima',
      countyFips: '53077',
      state: 'WA',
      cell: '46.60,-120.51',
    },
    userPlace: {
      zip: '98902',
      city: 'Yakima',
      county: 'Yakima',
      countyFips: '53077',
      state: 'WA',
    },
    filters: ['openNow'],
    page: 1,
    limit: 25,
    resultCount: 31,
    weakMatch: false,
    results: ['sal-7c41', 'sal-3f17', 'sal-8821'],
    servedFrom: 'norse_api',
    cacheHits: {
      classify: false,
      embedding: true,
    },
    botVerdict: 'allow',
    latencyMs: 412,
  },
  'search.website-v2-page-2': {
    event: 'search',
    eventId: '01a2ee3f-245c-7ff2-8287-321ccfb84f9f',
    eventVersion: 1,
    ts: '2027-01-07T03:43:10.118Z',
    requestId: '01a2ee3f-245c-7ff2-8287-321ccfb84f9f',
    searchId: '01a2ee3f-245c-7ff2-8287-321ccfb84f9f',
    parentRequestId: '01a2ee3e-39fc-7a6e-9463-90181c53a2c2',
    refinementType: 'next_page',
    sessionId: '9c1e4b7a2f3d4e8b9a1c6d5e0f7a2b3c',
    tenantId: 'bad518d2-c4f3-4e41-9692-17b48f2f384e',
    consumerId: 'norse-web',
    surface: 'website',
    widgetId: null,
    websiteId: '3c1f9a2b-4d5e-4f60-8a7b-9c0d1e2f3a4b',
    utmSource: 'yakima-health-district',
    referrerHost: 'www.google.com',
    apiVersion: 'v2',
    engine: 'v2',
    modelVersion: 'm-2026.11',
    rulesVersion: 'r-14',
    queryType: 'text',
    query: 'we got a shut off notice for the 28th and the kids havent eaten',
    locale: 'en',
    limitedLocale: false,
    request: {
      needs: ['N-HOU-05', 'N-FOD-01'],
      passedNeeds: ['N-MON-01'],
      urgency: 'U-1',
    },
    needs: [
      {
        code: 'N-HOU-05',
        state: 'use',
        source: 'caller',
      },
      {
        code: 'N-FOD-01',
        state: 'use',
        source: 'caller',
      },
    ],
    urgency: {
      value: 'U-1',
      source: 'caller',
      state: 'use',
    },
    questions: [],
    place: {
      mode: 'radius',
      distance: 10,
      zip: '98901',
      city: 'Yakima',
      county: 'Yakima',
      countyFips: '53077',
      state: 'WA',
      cell: '46.60,-120.51',
    },
    userPlace: {
      zip: '98902',
      city: 'Yakima',
      county: 'Yakima',
      countyFips: '53077',
      state: 'WA',
    },
    filters: ['openNow'],
    page: 2,
    limit: 25,
    resultCount: 31,
    weakMatch: false,
    results: ['sal-7c41', 'sal-3f17', 'sal-8821'],
    servedFrom: 'norse_api',
    cacheHits: {
      classify: false,
      embedding: true,
    },
    botVerdict: 'allow',
    latencyMs: 412,
  },
  'search.website-v2': {
    event: 'search',
    eventId: '01a2ee3d-4f9c-7b65-86e8-a67220e5cf56',
    eventVersion: 1,
    ts: '2027-01-07T03:42:05.212Z',
    requestId: '01a2ee3d-4f9c-7b65-86e8-a67220e5cf56',
    searchId: '01a2ee3d-4f9c-7b65-86e8-a67220e5cf56',
    parentRequestId: null,
    refinementType: null,
    sessionId: '9c1e4b7a2f3d4e8b9a1c6d5e0f7a2b3c',
    tenantId: 'bad518d2-c4f3-4e41-9692-17b48f2f384e',
    consumerId: 'norse-web',
    surface: 'website',
    widgetId: null,
    websiteId: '3c1f9a2b-4d5e-4f60-8a7b-9c0d1e2f3a4b',
    utmSource: 'yakima-health-district',
    referrerHost: 'www.google.com',
    apiVersion: 'v2',
    engine: 'v2',
    modelVersion: 'm-2026.11',
    rulesVersion: 'r-14',
    queryType: 'text',
    query: 'we got a shut off notice for the 28th and the kids havent eaten',
    locale: 'en',
    limitedLocale: false,
    request: {
      needs: [],
      passedNeeds: [],
      urgency: null,
    },
    needs: [
      {
        code: 'N-HOU-05',
        state: 'use',
        source: 'inferred',
        confidence: 0.98,
      },
      {
        code: 'N-FOD-01',
        state: 'use',
        source: 'inferred',
        confidence: 0.99,
      },
      {
        code: 'N-MON-01',
        state: 'ask',
        source: 'inferred',
        confidence: 0.41,
      },
    ],
    urgency: {
      value: 'U-2',
      source: 'inferred',
      state: 'ask',
    },
    questions: ['confirm_urgency', 'find_need'],
    place: {
      mode: 'radius',
      distance: 10,
      zip: '98901',
      city: 'Yakima',
      county: 'Yakima',
      countyFips: '53077',
      state: 'WA',
      cell: '46.60,-120.51',
    },
    userPlace: {
      zip: '98902',
      city: 'Yakima',
      county: 'Yakima',
      countyFips: '53077',
      state: 'WA',
    },
    filters: ['openNow'],
    page: 1,
    limit: 25,
    resultCount: 24,
    weakMatch: false,
    results: ['sal-7c41', 'sal-2b90', 'sal-8821', 'sal-5102'],
    servedFrom: 'norse_api',
    cacheHits: {
      classify: false,
      embedding: true,
    },
    botVerdict: 'allow',
    latencyMs: 412,
  },
};

const fixtureNames = Object.keys(FIXTURES).sort();

/** A deep copy, so a test can change it. */
function fixture(name: string): Record<string, unknown> {
  return structuredClone(FIXTURES[name]);
}

type EventClass =
  | typeof SearchFromApiEventDto
  | typeof SearchFromCacheEventDto
  | typeof ResourceFetchEventDto;

/** The event class each example payload is built as. */
function classOf(name: string): EventClass {
  if (name.startsWith('resource_fetch.')) return ResourceFetchEventDto;
  if (name === 'search.norse-cache') return SearchFromCacheEventDto;
  return SearchFromApiEventDto;
}

/** Unknown fields fail, so a cache-hit search cannot carry a query or results. */
const OPTIONS = {
  whitelist: true,
  forbidNonWhitelisted: true,
  forbidUnknownValues: true,
};

function flatten(errors: ValidationError[], parent = ''): string[] {
  return errors.flatMap((e) => {
    const path = parent ? `${parent}.${e.property}` : e.property;
    return [
      ...Object.values(e.constraints ?? {}).map((m) => `${path}: ${m}`),
      ...flatten(e.children ?? [], path),
    ];
  });
}

function build<T extends object>(cls: ClassConstructor<T>, payload: object): T {
  return plainToInstance(cls, payload);
}

const errorsOf = (cls: EventClass, payload: object) =>
  flatten(
    validateSync(build(cls as ClassConstructor<object>, payload), OPTIONS),
  );
const isValid = (cls: EventClass, payload: object) =>
  errorsOf(cls, payload).length === 0;

const API = SearchFromApiEventDto;
const CACHE = SearchFromCacheEventDto;
const FETCH = ResourceFetchEventDto;

describe('analytics event contract (class-validator)', () => {
  it.each(fixtureNames)('%s passes', (name) => {
    expect(errorsOf(classOf(name), fixture(name))).toEqual([]);
  });

  it('builds nested DTOs from the payload', () => {
    const search = build(API, fixture('search.website-v2'));
    expect(search.needs[0]).toBeInstanceOf(NeedStateDto);
  });

  it('accepts nullable fields as null or left out', () => {
    for (const name of ['search.website-v1', 'resource_fetch.website']) {
      const payload = fixture(name);
      for (const [field, value] of Object.entries(payload)) {
        if (value === null) delete payload[field];
      }
      expect(errorsOf(classOf(name), payload)).toEqual([]);
    }
  });

  it('accepts ts in UTC or with an offset', () => {
    for (const ts of [
      '2027-01-07T03:42:05Z',
      '2027-01-07T05:42:05.123+02:00',
    ]) {
      expect(errorsOf(API, { ...fixture('search.website-v2'), ts })).toEqual(
        [],
      );
    }
  });

  describe('rejects', () => {
    const v2 = () => fixture('search.website-v2');
    const cache = () => fixture('search.norse-cache');
    const fetch = () => fixture('resource_fetch.website');

    it.each(['event', 'eventId', 'eventVersion', 'ts', 'tenantId', 'surface'])(
      'a missing payload field: %s',
      (field) => {
        for (const [cls, make] of [
          [API, v2],
          [CACHE, cache],
          [FETCH, fetch],
        ] as const) {
          const payload = make();
          delete payload[field];
          expect(isValid(cls, payload)).toBe(false);
        }
      },
    );

    it('an event name or servedFrom that does not match the class', () => {
      expect(isValid(FETCH, { ...fetch(), event: 'resource_viewed' })).toBe(
        false,
      );
      expect(isValid(FETCH, { ...fetch(), event: 'search' })).toBe(false);
      expect(isValid(API, { ...v2(), servedFrom: 'norse_cache' })).toBe(false);
      expect(isValid(CACHE, { ...cache(), servedFrom: 'cdn' })).toBe(false);
    });

    it('a field of the wrong type, without converting it', () => {
      expect(isValid(FETCH, { ...fetch(), rank: '3' })).toBe(false);
      expect(isValid(API, { ...v2(), eventVersion: '1' })).toBe(false);
      expect(isValid(API, { ...v2(), results: 'sal-7c41' })).toBe(false);
      expect(isValid(API, { ...v2(), sessionId: 42 })).toBe(false);
      expect(isValid(API, { ...v2(), place: 'Yakima' })).toBe(false);
    });

    it('a malformed payload value', () => {
      expect(isValid(API, { ...v2(), tenantId: 'tenant-1' })).toBe(false);
      expect(isValid(API, { ...v2(), eventId: '01JH3Q8Z5K-A' })).toBe(false);
      expect(isValid(FETCH, { ...fetch(), searchId: '01JH3Q9B2T-B' })).toBe(
        false,
      );
      expect(
        isValid(CACHE, { ...cache(), resultsFromSearchId: 'not-a-uuid' }),
      ).toBe(false);
      // a UUIDv4 is not enough
      expect(
        isValid(API, {
          ...v2(),
          eventId: 'bad518d2-c4f3-4e41-9692-17b48f2f384e',
        }),
      ).toBe(false);
      for (const ts of [
        '2027-01-07 03:42:05Z',
        '2027-01-07',
        '2027-01-07T03:42:05',
        '2027-02-30T03:42:05Z',
      ]) {
        expect(isValid(API, { ...v2(), ts })).toBe(false);
      }
      expect(isValid(API, { ...v2(), surface: 'mobile' })).toBe(false);
      expect(isValid(API, { ...v2(), eventVersion: 0 })).toBe(false);
      expect(isValid(API, { ...v2(), eventVersion: 2 })).toBe(false);
      expect(isValid(API, { ...v2(), cacheHits: { classify: 'yes' } })).toBe(
        false,
      );
      expect(
        errorsOf(API, { ...v2(), cacheHits: { classify: true, redis: true } }),
      ).toEqual(['cacheHits.redis: property redis should not exist']);
    });

    it('an unknown field, at the top or nested', () => {
      expect(errorsOf(FETCH, { ...fetch(), keyId: null })).toEqual([
        'keyId: property keyId should not exist',
      ]);
      expect(errorsOf(FETCH, { ...fetch(), resourceTitle: 'Pantry' })).toEqual([
        'resourceTitle: property resourceTitle should not exist',
      ]);
      expect(isValid(API, { ...v2(), queryHash: 'abc' })).toBe(false);
      const need = {
        code: 'N-FOD-01',
        state: 'use',
        source: 'caller',
        tier: 1,
      };
      expect(errorsOf(API, { ...v2(), needs: [need] })).toEqual([
        'needs.0.tier: property tier should not exist',
      ]);
    });

    it('copied query, results or locale on a cache-hit search', () => {
      expect(isValid(CACHE, { ...cache(), query: 'food' })).toBe(false);
      expect(isValid(CACHE, { ...cache(), results: ['sal-1'] })).toBe(false);
      expect(isValid(CACHE, { ...cache(), locale: 'en' })).toBe(false);
    });

    it('a cache-hit search without resultsFromSearchId', () => {
      const payload = cache();
      delete payload.resultsFromSearchId;
      expect(isValid(CACHE, payload)).toBe(false);
    });

    it('values outside the v2 enums', () => {
      const need = { code: 'N-FOD-01', state: 'offered', source: 'caller' };
      expect(errorsOf(API, { ...v2(), needs: [need] })).toEqual([
        'needs.0.state: state must be one of the following values: use, ask',
      ]);
      const urgency = { value: 'U-9', source: 'caller', state: 'use' };
      expect(isValid(API, { ...v2(), urgency })).toBe(false);
    });

    it('a context field outside its limits', () => {
      expect(isValid(API, { ...v2(), websiteId: '3c1f' })).toBe(false);
      expect(isValid(API, { ...v2(), utmSource: '' })).toBe(false);
      expect(isValid(API, { ...v2(), utmSource: 'u'.repeat(101) })).toBe(false);
      expect(isValid(API, { ...v2(), referrerHost: 'h'.repeat(254) })).toBe(
        false,
      );
      expect(isValid(API, { ...v2(), widgetId: 'w'.repeat(129) })).toBe(false);
      expect(isValid(API, { ...v2(), utmSource: 'u'.repeat(100) })).toBe(true);
    });

    it('more needs than NEEDS_MAX in a list', () => {
      const need = v2().needs[0];
      expect(isValid(API, { ...v2(), needs: Array(51).fill(need) })).toBe(
        false,
      );
      expect(isValid(API, { ...v2(), needs: Array(50).fill(need) })).toBe(true);
      const request = v2().request as Record<string, unknown>;
      expect(
        isValid(API, {
          ...v2(),
          request: { ...request, passedNeeds: Array(51).fill('N-FOD') },
        }),
      ).toBe(false);
    });

    it('a query longer than the search request allows', () => {
      expect(isValid(API, { ...v2(), query: 'q'.repeat(501) })).toBe(false);
      expect(isValid(API, { ...v2(), query: 'q'.repeat(500) })).toBe(true);
    });

    it('surface api on a cache-hit search', () => {
      expect(isValid(CACHE, { ...cache(), surface: 'api' })).toBe(false);
      expect(isValid(CACHE, { ...cache(), surface: 'widget' })).toBe(true);
      expect(isValid(API, { ...v2(), surface: 'api' })).toBe(true);
    });

    it('a refinementType or botVerdict outside its list', () => {
      expect(isValid(API, { ...v2(), refinementType: 'sort' })).toBe(false);
      expect(isValid(API, { ...v2(), botVerdict: 'maybe' })).toBe(false);
    });

    it('a malformed zip, county FIPS or state', () => {
      for (const place of [
        { zip: '9890A' },
        { zip: '989010' },
        { zip: '-9890' },
        { countyFips: '5307' },
        { countyFips: '+5307' },
        { state: 'wa' },
        { state: 'WAS' },
        { state: 'W1' },
      ]) {
        expect(isValid(API, { ...v2(), userPlace: place })).toBe(false);
      }
    });

    it('coordinates in userPlace', () => {
      const userPlace = { zip: '98902', lat: 46.6, lon: -120.5 };
      expect(isValid(API, { ...v2(), userPlace })).toBe(false);
    });
  });
});
