import { ClassConstructor, plainToInstance } from 'class-transformer';
import { ValidationError, validateSync } from 'class-validator';
import { contractClassFor } from './contract-class';
import { ResourceFetchEventDto } from './dto/resource-fetch-event.dto';
import {
  SearchFromApiEventDto,
  SearchFromCacheEventDto,
} from './dto/search-event.dto';
import { NeedStateDto } from './dto/search-parts.dto';
import { FIXTURES, fixture } from './testing/contract-fixtures';

const fixtureNames = Object.keys(FIXTURES).sort();

type EventClass =
  | typeof SearchFromApiEventDto
  | typeof SearchFromCacheEventDto
  | typeof ResourceFetchEventDto;

/** The event class each example payload is built as. */
function classOf(name: string): EventClass {
  const cls = contractClassFor(FIXTURES[name]);
  if (!cls) throw new Error(`no contract class for fixture ${name}`);
  return cls as EventClass;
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
    for (const name of [
      'search.website-v1',
      'search.norse-cache',
      'resource_fetch.website',
    ]) {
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

    it('fields about a Norse-API call on a cache-hit search', () => {
      expect(
        isValid(CACHE, {
          ...cache(),
          requestId: '01a2ee42-cddc-7dde-a1dd-0ba00ab4946b',
        }),
      ).toBe(false);
      expect(isValid(CACHE, { ...cache(), latencyMs: 12 })).toBe(false);
      expect(
        isValid(CACHE, { ...cache(), cacheHits: { classify: true } }),
      ).toBe(false);
    });

    it.each([
      'apiVersion',
      'locale',
      'questions',
      'resultCount',
      'results',
      'needs',
    ])(
      'a cache-hit search without %s (the search_from_cache CHECK needs it)',
      (field) => {
        const payload = cache();
        delete payload[field];
        expect(isValid(CACHE, payload)).toBe(false);
      },
    );

    it('raw place input on a stored cache-hit search', () => {
      expect(isValid(CACHE, { ...cache(), coordinates: [-120.5, 46.6] })).toBe(
        false,
      );
      expect(isValid(CACHE, { ...cache(), region: 'region-1' })).toBe(false);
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

    it('filters: at most FILTERS_MAX entries of at most FILTER_MAX_LENGTH', () => {
      const entry = 'languages:Spanish';
      expect(isValid(API, { ...v2(), filters: Array(51).fill(entry) })).toBe(
        false,
      );
      expect(isValid(API, { ...v2(), filters: Array(50).fill(entry) })).toBe(
        true,
      );
      expect(isValid(API, { ...v2(), filters: ['f'.repeat(201)] })).toBe(false);
      expect(isValid(API, { ...v2(), filters: ['f'.repeat(200)] })).toBe(true);
      expect(isValid(API, { ...v2(), filters: [] })).toBe(true);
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

    it('a refinementType, botVerdict or entry outside its list', () => {
      expect(isValid(API, { ...v2(), refinementType: 'sort' })).toBe(false);
      expect(isValid(API, { ...v2(), sort: 'newest' })).toBe(false);
      expect(isValid(API, { ...v2(), botVerdict: 'maybe' })).toBe(false);
      expect(isValid(FETCH, { ...fetch(), entry: 'search' })).toBe(false);
      for (const entry of ['search_card', 'topic_card', 'deep_link', null]) {
        expect(isValid(FETCH, { ...fetch(), entry })).toBe(true);
      }
    });

    it.each([
      'next_page',
      'refine',
      'widened_distance',
      'answered_questions',
      'filter_changed',
      'sort_changed',
      'age_changed',
      'narrowed_distance',
      'area_changed',
    ])('accepts refinementType %s', (refinementType) => {
      expect(isValid(API, { ...v2(), refinementType })).toBe(true);
      expect(isValid(CACHE, { ...cache(), refinementType })).toBe(true);
    });

    it.each(['relevance', 'distance', 'name', 'organization', null])(
      'accepts sort %s',
      (sort) => {
        expect(isValid(API, { ...v2(), sort })).toBe(true);
        expect(isValid(CACHE, { ...cache(), sort })).toBe(true);
      },
    );

    it('an empty or too long queryLabel', () => {
      const valid = (queryLabel: unknown) =>
        isValid(API, { ...v2(), queryLabel }) &&
        isValid(CACHE, { ...cache(), queryLabel });
      expect(valid('Food Pantries')).toBe(true);
      expect(valid('a'.repeat(200))).toBe(true);
      expect(valid(null)).toBe(true);
      expect(isValid(API, { ...v2(), queryLabel: '' })).toBe(false);
      expect(isValid(API, { ...v2(), queryLabel: 'a'.repeat(201) })).toBe(
        false,
      );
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
