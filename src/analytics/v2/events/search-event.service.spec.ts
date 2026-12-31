import { contractErrors } from '../../contract/contract-errors';
import { SearchFromApiEventDto } from '../../contract/dto/search-event.dto';
import { AnalyticsEventQueue } from '../queue/analytics-event-queue.service';
import { EventEmitter } from 'events';
import { Logger } from '@nestjs/common';
import type { Request } from 'express';
import {
  languageIndexSuffix,
  SUPPORTED_LANGUAGES,
} from '../../../common/locales';

import type { AnalyticsRequestContext } from '../context/analytics-context';
import type {
  V1SearchEventQuery,
  V2SearchEventQuery,
  V2SearchEventResponse,
} from './search-event.types';
import { facetFilters, SearchEventService } from './search-event.service';
import { SearchPlaceService } from './search-place.service';

const REQUEST_ID = '01934d8e-1f2a-7b3c-8d4e-5f6a7b8c9d0e';
const TENANT_ID = 'bad518d2-c4f3-4e41-9692-17b48f2f384e';

/** A request whose response has not been sent yet; `finish()` sends it. */
function pendingRequest() {
  const res = Object.assign(new EventEmitter(), { writableFinished: false });
  const req = {
    id: REQUEST_ID,
    tenantId: TENANT_ID,
    res,
  } as unknown as Request;
  return {
    req,
    finish: () => res.emit('finish'),
    close: () => res.emit('close'),
  };
}

/** A visitor on Norse's website, with every context field set. */
const NORSE_CONTEXT: AnalyticsRequestContext = {
  consumerId: 'norse-web',
  trusted: true,
  surface: 'website',
  widgetId: null,
  sessionId: '9c1e4b7a2f3d4e8b9a1c6d5e0f7a2b3c',
  websiteId: 'de2efdc0-4651-4e1a-bcc5-32da87b5d7f1',
  utmSource: 'newsletter',
  referrerHost: 'www.google.com',
  botVerdict: 'allow',
  userCoords: [-122.33, 47.61],
  entry: null,
  searchId: null,
  rank: null,
  parentRequestId: '01934d8e-0000-7000-8000-000000000001',
  refinementType: 'next_page',
};

/** A v1 request with the DTO defaults (what the controller passes after validation). */
const V1_QUERY: V1SearchEventQuery = {
  query: 'food',
  query_type: 'text',
  page: 1,
  limit: 25,
  distance: 0,
  filters: {},
  sort: 'relevance',
};

/** A v2 request with the DTO defaults. */
const V2_QUERY: V2SearchEventQuery = { page: 1, limit: 25, distance: 0 };

/** The smallest v2 answer: no hits, no question. */
const V2_RESPONSE: V2SearchEventResponse = {
  search: { hits: { hits: [] } },
  model_version: null,
  rules_version: 'r-14',
  weak_match: false,
  intent: {
    query: null,
    needs: [],
    urgency: { value: 'U-4', source: 'default', state: 'drop' },
  },
  clarification: { questions: [] },
};

const PLACE = {
  mode: 'radius' as const,
  distance: 10,
  cell: '46.60,-120.51',
  zip: '98901',
  city: 'Yakima',
  county: 'Yakima County',
  state: 'WA',
};
const USER_PLACE = {
  zip: '98902',
  city: 'Yakima',
  county: 'Yakima County',
  state: 'WA',
};

const hit = (id: string) => ({ _source: { service_at_location_id: id } });

const flush = () => new Promise((resolve) => setImmediate(resolve));

function loggedEvents(debug: jest.SpyInstance): Record<string, any>[] {
  return debug.mock.calls
    .map(([message]) => String(message))
    .filter((message) => message.startsWith('[analytics-event] {'))
    .map((message) => JSON.parse(message.slice('[analytics-event] '.length)));
}

const queued = (enqueue: jest.Mock) =>
  enqueue.mock.calls.map(([event]) => JSON.parse(JSON.stringify(event)));

describe('SearchEventService', () => {
  let places: { place: jest.Mock; userPlace: jest.Mock };
  let service: SearchEventService;
  let queue: AnalyticsEventQueue;
  let enqueue: jest.Mock;
  let debug: jest.SpyInstance;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    places = {
      place: jest.fn().mockResolvedValue(null),
      userPlace: jest.fn().mockResolvedValue(null),
    };
    enqueue = jest.fn();
    queue = { enqueue } as unknown as AnalyticsEventQueue;
    service = new SearchEventService(
      places as unknown as SearchPlaceService,
      queue,
    );
    debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  const v1 = (query: Partial<V1SearchEventQuery> = {}) => ({
    acceptLanguage: 'en',
    query: { ...V1_QUERY, ...query },
    response: { search: { hits: { hits: [] } } },
    startedAt: Date.now() - 50,
  });

  /** Records through the service, sends the response and returns the logged event. */
  async function logged(
    record: (req: Request) => void,
    context?: AnalyticsRequestContext,
  ): Promise<Record<string, any>> {
    const { req, finish } = pendingRequest();
    if (context) {
      Object.assign(req, {
        analyticsContext: context,
        get: (name: string) => (name === 'x-surface' ? 'website' : undefined),
      });
    }
    record(req);
    finish();
    await flush();
    const events = loggedEvents(debug);
    expect(events).toHaveLength(1);
    // Nothing checks the contract at runtime: this test does.
    expect(contractErrors(SearchFromApiEventDto, events[0])).toEqual([]);
    return events[0];
  }

  describe('v1 event', () => {
    const response = {
      search: {
        hits: { total: { value: 40 }, hits: [hit('sal-1'), hit('sal-2'), {}] },
      },
    };

    it('maps the request, the response, the context and the places, and passes the contract', async () => {
      places.place.mockResolvedValue(PLACE);
      places.userPlace.mockResolvedValue(USER_PLACE);
      const event = await logged(
        (req) =>
          service.recordV1(req, {
            acceptLanguage: 'es-MX,es;q=0.9',
            query: {
              query: 'food pantry',
              query_type: 'text',
              page: 2,
              limit: 25,
              coords: [-120.5059, 46.6021],
              distance: 10,
              filters: {
                languages: ['Spanish', 'English'],
                service_type: 'Food',
              },
              sort: 'distance',
            },
            response,
            startedAt: Date.now() - 50,
          }),
        NORSE_CONTEXT,
      );

      expect(warn).not.toHaveBeenCalled();
      expect(event).toMatchObject({
        event: 'search',
        eventId: REQUEST_ID,
        requestId: REQUEST_ID,
        searchId: REQUEST_ID,
        eventVersion: 1,
        tenantId: TENANT_ID,
        sessionId: NORSE_CONTEXT.sessionId,
        surface: 'website',
        consumerId: 'norse-web',
        parentRequestId: NORSE_CONTEXT.parentRequestId,
        refinementType: 'next_page',
        websiteId: NORSE_CONTEXT.websiteId,
        utmSource: 'newsletter',
        referrerHost: 'www.google.com',
        botVerdict: 'allow',
        servedFrom: 'norse_api',
        apiVersion: 'v1',
        engine: 'classic',
        queryType: 'text',
        query: 'food pantry',
        queryLabel: null,
        locale: 'es',
        limitedLocale: null,
        request: null,
        needs: [],
        urgency: null,
        questions: [],
        page: 2,
        limit: 25,
        resultCount: 3,
        weakMatch: null,
        results: ['sal-1', 'sal-2'],
        filters: [
          'languages:English',
          'languages:Spanish',
          'service_type:Food',
        ],
        sort: 'distance',
        place: PLACE,
        userPlace: USER_PLACE,
      });
      expect(places.place).toHaveBeenCalledWith(
        expect.objectContaining({ coords: [-120.5059, 46.6021], distance: 10 }),
      );
      expect(places.userPlace).toHaveBeenCalledWith(NORSE_CONTEXT.userCoords);
      expect(event.latencyMs).toBeGreaterThanOrEqual(50);
    });

    it('keeps only text queries and names the hybrid engine', async () => {
      const taxonomy = await logged((req) =>
        service.recordV1(
          req,
          v1({ query: ['LH-3500'], query_type: 'taxonomy' }),
        ),
      );
      debug.mockClear();
      const hybrid = await logged((req) =>
        service.recordV1(req, v1({ query: 'shelter', query_type: 'hybrid' })),
      );

      expect(taxonomy.query).toBeNull();
      expect(hybrid.engine).toBe('hybrid');
    });

    it.each([
      ['taxonomy', ' Food Pantries ', 'Food Pantries'],
      ['taxonomy', 'Food\u0000 Pantries', 'Food Pantries'],
      ['taxonomy', 'a'.repeat(300), 'a'.repeat(200)],
      ['taxonomy', `${'a'.repeat(199)}🍎`, 'a'.repeat(199)],
      ['taxonomy', '  ', null],
      ['taxonomy', undefined, null],
      ['text', 'Food Pantries', null],
      ['hybrid', 'Food Pantries', null],
    ] as const)(
      'queryLabel of a %s search with label %p',
      async (query_type, query_label, expected) => {
        const event = await logged((req) =>
          service.recordV1(
            req,
            v1({ query: 'BD-1800', query_type, query_label }),
          ),
        );
        expect(event).toMatchObject({ query: 'BD-1800', queryLabel: expected });
      },
    );

    it('a partner call without context: surface api, no session, still valid', async () => {
      const event = await logged((req) =>
        service.recordV1(req, {
          acceptLanguage: undefined,
          query: V1_QUERY,
          response: { search: { hits: { hits: [] } } },
          startedAt: Date.now(),
        }),
      );

      expect(warn).not.toHaveBeenCalled();
      expect(event).toMatchObject({
        surface: 'api',
        sessionId: null,
        consumerId: null,
        locale: 'en',
        page: 1,
        limit: 25,
        resultCount: 0,
        results: [],
        place: null,
        userPlace: null,
      });
    });

    it.each([
      ['es-MX,es;q=0.9', 'es'],
      ['EN', 'en'],
      ['zh-Hans', 'zh-hans'],
      ['zh-Hant-TW,zh;q=0.8', 'zh-hant'],
      ['en-US', 'en'],
      ['', 'en'],
    ])('locale: %p gives %p', async (header, locale) => {
      const event = await logged((req) =>
        service.recordV1(req, { ...v1(), acceptLanguage: header }),
      );

      expect(event.locale).toBe(locale);
    });

    it.each(SUPPORTED_LANGUAGES.flatMap((c) => [c, c.replace('-', '_')]))(
      'locale: %p names the language of the index the search reads',
      async (header) => {
        const event = await logged((req) =>
          service.recordV1(req, { ...v1(), acceptLanguage: header }),
        );

        expect(event.locale.replace('-', '_')).toBe(
          languageIndexSuffix(header),
        );
      },
    );
  });

  describe('facetFilters (v1 filters)', () => {
    it('no filters (the DTO default {}): an empty list', () => {
      expect(facetFilters({})).toEqual([]);
    });

    it('one entry per value, trimmed, sorted, without repeats', () => {
      expect(
        facetFilters({
          ' languages ': [' Spanish', 'English', 'Spanish'],
          age_group: 'Seniors',
        }),
      ).toEqual([
        'age_group:Seniors',
        'languages:English',
        'languages:Spanish',
      ]);
    });

    it('skips empty keys and values', () => {
      expect(facetFilters({ d: ['', '  ', 'ok'], ' ': 'x' })).toEqual(['d:ok']);
    });

    it('cuts a long entry and keeps at most 50, so the event never fails on them', () => {
      const many = Object.fromEntries(
        Array.from({ length: 60 }, (_, i) => [
          `k${String(i).padStart(2, '0')}`,
          'v',
        ]),
      );
      const result = facetFilters({ ...many, a: 'x'.repeat(500) });

      expect(result).toHaveLength(50);
      expect(result[0]).toHaveLength(200);
      expect(result[1]).toBe('k00:v');
      // Sorted first, then cut to 50: the last one kept is k48.
      expect(result[result.length - 1]).toBe('k48:v');
    });

    it('two long values with the same first 200 characters are one entry', () => {
      const long = 'x'.repeat(300);
      expect(facetFilters({ a: [`${long}1`, `${long}2`] })).toEqual([
        `a:${'x'.repeat(198)}`,
      ]);
    });

    it('a value with a colon stays whole after the key (split on the first colon)', () => {
      expect(facetFilters({ region: 'state:WA' })).toEqual(['region:state:WA']);
    });

    it('keys like __proto__ are plain keys', () => {
      expect(
        facetFilters(JSON.parse('{"__proto__":"x","constructor":"y"}')),
      ).toEqual(['__proto__:x', 'constructor:y']);
    });
  });

  describe('v2 event', () => {
    const response: V2SearchEventResponse = {
      search: { hits: { hits: [hit('sal-7'), hit('sal-8')] } },
      model_version: 'm-2026.11',
      rules_version: 'r-14',
      weak_match: false,
      intent: {
        query: 'we got a shut off notice',
        needs: [
          {
            value: 'N-HOU-05',
            state: 'use',
            source: 'inferred',
            confidence: 0.98,
          },
          { value: 'N-MON-01', state: 'ask', source: 'inferred' },
        ],
        urgency: { value: 'U-2', source: 'inferred', state: 'ask' },
      },
      clarification: {
        questions: [
          { kind: 'urgency_ask', about: '', placement: 'with_results' },
          { kind: 'area', about: 'N-FOD', placement: 'before_results' },
        ],
      },
    };

    it('records the urgency the engine used: crisis=yes is U-0, not_needed joins passedNeeds', async () => {
      const event = await logged((req) =>
        service.recordV2(req, {
          acceptLanguage: 'en',
          query: {
            ...V2_QUERY,
            not_needed: ['N-FOD', 'N-MON-01'],
            crisis: 'yes',
          },
          response,
          startedAt: Date.now(),
        }),
      );
      expect(event.request).toEqual({
        needs: [],
        passedNeeds: ['N-FOD', 'N-MON-01'],
        urgency: 'U-0',
      });
    });

    it.each([
      [{ crisis: 'yes', urgency: 'U-2' }, 'U-0'],
      [{ crisis: 'no', urgency: 'U-2' }, 'U-2'],
      [{ crisis: 'unanswered' }, null],
    ] as const)('crisis %j records urgency %s', async (answer, urgency) => {
      const event = await logged((req) =>
        service.recordV2(req, {
          acceptLanguage: 'en',
          query: { ...V2_QUERY, ...answer },
          response,
          startedAt: Date.now(),
        }),
      );
      expect(event.request.urgency).toBe(urgency);
    });

    it('stores what v2 returned unchanged, and passes the contract', async () => {
      const event = await logged((req) =>
        service.recordV2(req, {
          acceptLanguage: 'en',
          query: {
            ...V2_QUERY,
            needs: ['N-HOU-05'],
            not_needed: ['N-MON-01'],
            urgency: 'U-1',
          },
          response,
          startedAt: Date.now(),
        }),
      );

      expect(warn).not.toHaveBeenCalled();
      expect(event).toMatchObject({
        apiVersion: 'v2',
        engine: 'v2',
        modelVersion: 'm-2026.11',
        rulesVersion: 'r-14',
        queryType: 'text',
        query: 'we got a shut off notice',
        locale: 'en',
        limitedLocale: false,
        request: {
          needs: ['N-HOU-05'],
          passedNeeds: ['N-MON-01'],
          urgency: 'U-1',
        },
        needs: [
          {
            code: 'N-HOU-05',
            state: 'use',
            source: 'inferred',
            confidence: 0.98,
          },
          { code: 'N-MON-01', state: 'ask', source: 'inferred' },
        ],
        urgency: { value: 'U-2', source: 'inferred', state: 'ask' },
        questions: ['urgency::3', 'narrow:N-FOD:2'],
        queryLabel: null,
        sort: null,
        resultCount: 2,
        weakMatch: false,
        results: ['sal-7', 'sal-8'],
      });
    });

    it('a request without needs and an answer without hits still pass the contract', async () => {
      const event = await logged((req) =>
        service.recordV2(req, {
          acceptLanguage: 'ru',
          query: V2_QUERY,
          response: V2_RESPONSE,
          startedAt: Date.now(),
        }),
      );

      expect(warn).not.toHaveBeenCalled();
      expect(event).toMatchObject({
        query: null,
        locale: 'ru',
        limitedLocale: true,
        request: { needs: [], passedNeeds: [], urgency: null },
        needs: [],
        urgency: { value: 'U-4', source: 'default', state: 'drop' },
        questions: [],
        resultCount: 0,
        weakMatch: false,
        modelVersion: null,
        rulesVersion: 'r-14',
      });
    });
  });

  it('logs one valid event, only after the response has been sent', async () => {
    const { req, finish } = pendingRequest();

    service.recordV1(req, v1());
    await flush();
    expect(loggedEvents(debug)).toHaveLength(0);
    expect(enqueue).not.toHaveBeenCalled();

    finish();
    await flush();

    const events = loggedEvents(debug);
    expect(events).toHaveLength(1);
    expect(queued(enqueue)).toEqual(events);
    expect(events[0]).toMatchObject({
      event: 'search',
      eventId: REQUEST_ID,
      apiVersion: 'v1',
      place: null,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('a client that went away before the response still gets one event', async () => {
    const { req, finish, close } = pendingRequest();

    service.recordV1(req, v1());
    close();
    finish();
    await flush();

    expect(loggedEvents(debug)).toHaveLength(1);
  });

  it('names the widget only on the widget surface', async () => {
    const widget = { ...NORSE_CONTEXT, widgetId: 'yakima café' };
    const record = (req: Request) => service.recordV1(req, v1());
    expect(
      await logged(record, { ...widget, surface: 'widget' }),
    ).toMatchObject({ surface: 'widget', widgetId: 'yakima café' });
    debug.mockClear();
    expect(await logged(record, widget)).toMatchObject({
      surface: 'website',
      widgetId: null,
    });
  });

  it('without x-user-coords no userPlace is looked up', async () => {
    const event = await logged((req) => service.recordV1(req, v1()));

    expect(places.userPlace).not.toHaveBeenCalled();
    expect(event.userPlace).toBeNull();
  });

  it('a failure after the response is a warning, not an event', async () => {
    places.place.mockRejectedValue(new Error('boom'));
    const { req, finish } = pendingRequest();

    service.recordV1(req, v1());
    finish();
    await flush();

    expect(loggedEvents(debug)).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith(
      '[analytics-event] search event failed: Error: boom',
    );
  });

  it("Norse's own jobs (norse-web without x-surface) give no event", async () => {
    const job = pendingRequest();
    const visitor = pendingRequest();
    Object.assign(job.req, {
      analyticsContext: { trusted: true, surface: 'website' },
      get: () => undefined,
    });
    Object.assign(visitor.req, {
      analyticsContext: { trusted: true, surface: 'website' },
      get: (name: string) => (name === 'x-surface' ? 'website' : undefined),
    });

    service.recordV1(job.req, v1());
    service.recordV1(visitor.req, v1());
    job.finish();
    visitor.finish();
    await flush();

    expect(loggedEvents(debug)).toHaveLength(1);
  });

  it('without a response object it still logs, on the next turn', async () => {
    const req = { id: REQUEST_ID, tenantId: TENANT_ID } as unknown as Request;

    service.recordV1(req, v1());
    await flush();

    expect(loggedEvents(debug)).toHaveLength(1);
  });
});
