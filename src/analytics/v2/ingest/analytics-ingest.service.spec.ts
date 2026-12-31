import { AnalyticsEventQueue } from '../queue/analytics-event-queue.service';
import {
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';

import {
  cacheHitSearchEvent as cacheHit,
  INGEST_TEST_TENANT as TENANT,
} from '../../../common/testing/analytics-events';
import { fixture } from '../../contract/testing/contract-fixtures';
import { SearchPlaceService } from '../events/search-place.service';
import { AnalyticsIngestService } from './analytics-ingest.service';
import { contractErrors } from '../../contract/contract-errors';
import { VisitLinkEventDto } from '../../contract/dto/visit-link-event.dto';
import { VisitorHashService } from './visitor-hash.service';

const HMAC_KEY = 'a'.repeat(64);

/** A VisitorHashService with key version `version`, or none. */
const visitorHashService = (version: string | null) =>
  new VisitorHashService({
    get: () => (version === null ? undefined : `${version}:${HMAC_KEY}`),
  } as never);

/** Events logged by logAnalyticsEvent, parsed back. */
function loggedEvents(debug: jest.SpyInstance): Record<string, unknown>[] {
  return debug.mock.calls
    .map(([message]) => String(message))
    .filter((message) => message.startsWith('[analytics-event] {'))
    .map((message) => JSON.parse(message.slice('[analytics-event] '.length)));
}

/** The messages of the BadRequestException `run` throws. */
function messagesOf(run: () => void): string[] {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return (
      (error as BadRequestException).getResponse() as { message: string[] }
    ).message;
  }
  throw new Error('expected a BadRequestException');
}

const queued = (queue: { enqueue: jest.Mock }) =>
  queue.enqueue.mock.calls.map(([event]) => JSON.parse(JSON.stringify(event)));

describe('AnalyticsIngestService', () => {
  let service: AnalyticsIngestService;
  let queue: { enqueue: jest.Mock };
  let debug: jest.SpyInstance;
  let warn: jest.SpyInstance;
  let place: jest.Mock;
  let userPlace: jest.Mock;
  /** Work the service deferred to after the response. */
  let deferred: Promise<void>[];

  /** ingest(), then the work it deferred. */
  const ingest = async (
    tenantId: string,
    consumerId: string | null,
    events: Record<string, unknown>[],
  ) => {
    const result = service.ingest(tenantId, consumerId, events, (task) => {
      deferred.push(task());
    });
    await Promise.all(deferred);
    return result;
  };

  let hashService = visitorHashService('3');

  beforeEach(async () => {
    queue = { enqueue: jest.fn() };
    deferred = [];
    place = jest.fn().mockResolvedValue(null);
    userPlace = jest.fn().mockResolvedValue(null);
    const moduleRef = await Test.createTestingModule({
      providers: [
        AnalyticsIngestService,
        { provide: SearchPlaceService, useValue: { place, userPlace } },
        { provide: AnalyticsEventQueue, useFactory: () => queue },
        { provide: VisitorHashService, useFactory: () => hashService },
      ],
    }).compile();
    service = moduleRef.get(AnalyticsIngestService);
    debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  it('logs every event of a valid batch, with ts and consumerId set by the server', async () => {
    const before = Date.now();
    await ingest(TENANT, 'norse-web', [
      cacheHit({ ts: '2020-01-01T00:00:00.000Z', consumerId: 'spoofed' }),
      cacheHit({ eventId: '01a2ee42-cddc-7dde-a1dd-0ba00ab4946c' }),
    ]);

    const events = loggedEvents(debug);
    expect(events).toHaveLength(2);
    expect(queued(queue)).toEqual(events);
    for (const event of events) {
      expect(event.consumerId).toBe('norse-web');
      expect(Date.parse(String(event.ts))).toBeGreaterThanOrEqual(before);
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('records nothing before the response: the work is deferred', () => {
    const later: (() => Promise<void>)[] = [];
    service.ingest(TENANT, 'norse-web', [cacheHit()], (task) => {
      later.push(task);
    });
    expect(later).toHaveLength(1);
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('stores the place, never the raw coordinates, region or distance', async () => {
    place.mockResolvedValue({
      mode: 'radius',
      distance: 10,
      cell: '46.60,-120.51',
      zip: '98901',
      city: 'Yakima',
      county: 'Yakima County',
      state: 'WA',
    });
    await ingest(TENANT, 'norse-web', [cacheHit()]);

    expect(place).toHaveBeenCalledWith({
      coords: [-120.5059, 46.6021],
      region: undefined,
      distance: 10,
    });
    const [event] = queued(queue);
    expect(event.place).toEqual(expect.objectContaining({ zip: '98901' }));
    expect(event).not.toHaveProperty('coordinates');
    expect(event).not.toHaveProperty('region');
    expect(event).not.toHaveProperty('distance');
    expect(warn).not.toHaveBeenCalled();
  });

  it('stores the search fields as Norse sent them, with only place and userPlace added', async () => {
    await ingest(TENANT, 'norse-web', [cacheHit()]);

    const { coordinates, region, distance, ...sent } = cacheHit();
    void coordinates;
    void region;
    void distance;
    const [event] = queued(queue);
    expect(event).toEqual({
      ...sent,
      tenantId: TENANT,
      ts: expect.any(String),
      consumerId: 'norse-web',
      userPlace: null,
      place: null,
    });
  });

  describe('userPlace from userCoordinates (the user-coords cookie)', () => {
    const OAKLAND_PLACE = {
      zip: '94612',
      city: 'Oakland',
      county: 'Alameda County',
      countyFips: '06001',
      state: 'CA',
    };

    it('resolves it from the rounded point and never stores the raw value', async () => {
      userPlace.mockResolvedValue(OAKLAND_PLACE);
      await ingest(TENANT, 'norse-web', [
        cacheHit({ userCoordinates: [-122.2712, 37.8044] }),
      ]);

      expect(userPlace).toHaveBeenCalledWith([-122.27, 37.8]);
      const [event] = queued(queue);
      expect(event.userPlace).toEqual(OAKLAND_PLACE);
      expect(event).not.toHaveProperty('userCoordinates');
      expect(warn).not.toHaveBeenCalled();
    });

    it.each([
      ['left out', {}],
      ['null', { userCoordinates: null }],
      ['off the globe', { userCoordinates: [-122.27, 95] }],
    ])('%s: userPlace null, the event is stored', async (_name, overrides) => {
      await ingest(TENANT, 'norse-web', [cacheHit(overrides)]);

      expect(userPlace).not.toHaveBeenCalled();
      const [event] = queued(queue);
      expect(event.userPlace).toBeNull();
    });

    it('looks up place and userPlace at once, so the slower one bounds the wait', async () => {
      let started = 0;
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const held = async () => {
        started += 1;
        await gate;
        return null;
      };
      place.mockImplementation(held);
      userPlace.mockImplementation(held);

      service.ingest(
        TENANT,
        'norse-web',
        [cacheHit({ userCoordinates: [-122.27, 37.8] })],
        (task) => {
          deferred.push(task());
        },
      );
      await new Promise((resolve) => setImmediate(resolve));

      expect(started).toBe(2);
      release();
      await Promise.all(deferred);
      expect(queue.enqueue).toHaveBeenCalledTimes(1);
    });

    it('nothing found for the point: userPlace null', async () => {
      await ingest(TENANT, 'norse-web', [
        cacheHit({ userCoordinates: [-122.27, 37.8] }),
      ]);

      expect(userPlace).toHaveBeenCalled();
      expect(queued(queue)[0].userPlace).toBeNull();
    });

    it.each([
      ['one number', [-122.27]],
      ['three numbers', [-122.27, 37.8, 1]],
      ['strings', ['-122.27', '37.8']],
      ['not a list', '-122.27,37.8'],
    ])(
      'a value that is not a [lng, lat] pair (%s) breaks the contract',
      (_name, userCoordinates) => {
        expect(
          messagesOf(() =>
            service.ingest(TENANT, 'norse-web', [
              cacheHit({ userCoordinates }),
            ]),
          ).some((message) => message.startsWith('events[0].userCoordinates')),
        ).toBe(true);
      },
    );

    it('a resolved userPlace from Norse is refused: only Norse-API resolves it', () => {
      expect(
        messagesOf(() =>
          service.ingest(TENANT, 'norse-web', [
            cacheHit({ userPlace: OAKLAND_PLACE }),
          ]),
        ).some((message) => message.includes('userPlace')),
      ).toBe(true);
    });
  });

  it('stores a cache hit of a v2 search with its v2 fields', async () => {
    const v2 = {
      apiVersion: 'v2',
      engine: 'v2',
      modelVersion: 'm-2026.11',
      rulesVersion: 'r-14',
      limitedLocale: false,
      request: { needs: [], passedNeeds: [], urgency: null },
      needs: [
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
      urgency: { value: 'U-2', source: 'inferred', state: 'ask' },
      questions: ['confirm_urgency', 'find_need'],
      weakMatch: false,
    };
    await ingest(TENANT, 'norse-web', [cacheHit(v2)]);

    const [event] = queued(queue);
    expect(event).toEqual(expect.objectContaining(v2));
    expect(warn).not.toHaveBeenCalled();
  });

  it('stores the sort and the refinement type of a cache hit', async () => {
    const fields = {
      sort: 'name',
      parentRequestId: '01a2ee42-cddc-7dde-a1dd-0ba00ab49001',
      refinementType: 'sort_changed',
    };
    await ingest(TENANT, 'norse-web', [cacheHit(fields)]);
    expect(queued(queue)).toEqual([expect.objectContaining(fields)]);
  });

  it('stores the category name of a cache hit', async () => {
    const fields = {
      queryType: 'taxonomy',
      query: 'BD-1800',
      queryLabel: 'Food Pantries',
    };
    await ingest(TENANT, 'norse-web', [cacheHit(fields)]);
    expect(queued(queue)).toEqual([expect.objectContaining(fields)]);
  });

  it('records a batch in one task after the response, in order', async () => {
    const later: (() => Promise<void>)[] = [];
    const ids = Array.from(
      { length: 12 },
      (_, i) =>
        `01a2ee42-cddc-7dde-a1dd-0ba00ab49${String(i).padStart(3, '0')}`,
    );
    service.ingest(
      TENANT,
      'norse-web',
      ids.map((eventId) => cacheHit({ eventId })),
      (task) => {
        later.push(task);
      },
    );
    expect(later).toHaveLength(1);
    await later[0]();
    expect(queued(queue).map((event) => event.eventId)).toEqual(ids);
  });

  it('keeps recording the rest of a batch when one event fails', async () => {
    queue.enqueue.mockImplementationOnce(() => {
      throw new Error('queue down');
    });
    await ingest(TENANT, 'norse-web', [
      cacheHit(),
      cacheHit({ eventId: '01a2ee42-cddc-7dde-a1dd-0ba00ab4946c' }),
    ]);
    expect(queue.enqueue).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('reads a left-out distance as 0, as GET /search does', async () => {
    await ingest(TENANT, 'norse-web', [
      cacheHit({
        coordinates: undefined,
        region: 'region-1',
        distance: undefined,
      }),
    ]);
    expect(place).toHaveBeenCalledWith({
      coords: undefined,
      region: 'region-1',
      distance: 0,
    });
  });

  it('never throws after the response: a failure is only logged', async () => {
    queue.enqueue.mockImplementation(() => {
      throw new Error('queue down');
    });
    await expect(ingest(TENANT, 'norse-web', [cacheHit()])).resolves.toEqual({
      rejected: [],
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('cache-hit search event failed'),
    );
  });

  it.each([
    ['coordinates that are not a pair', { coordinates: [1] }],
    ['a non-finite distance', { distance: 'far' }],
    ['an unknown apiVersion', { apiVersion: 'v9' }],
    [
      'a resolved place (Norse-API resolves it)',
      { place: { mode: 'region', distance: 0 } },
    ],
    ['no locale', { locale: undefined }],
    ['no results', { results: undefined }],
    ['a need that breaks NeedStateDto', { needs: [{ code: 1 }] }],
    [
      'an unknown field in a need',
      {
        needs: [
          { code: 'N-FOD-01', state: 'use', source: 'inferred', extra: 1 },
        ],
      },
    ],
    [
      'an urgency that breaks UrgencyStateDto',
      { urgency: { value: 'U-9', source: 'inferred', state: 'ask' } },
    ],
  ])('rejects %s with 400', (_name, overrides) => {
    expect(() =>
      service.ingest(TENANT, 'norse-web', [cacheHit(overrides)]),
    ).toThrow(BadRequestException);
  });

  it('compares the tenant case-insensitively and logs the x-tenant-id value', async () => {
    await ingest(TENANT.toUpperCase(), 'norse-web', [cacheHit()]);
    const events = loggedEvents(debug);
    expect(events).toHaveLength(1);
    expect(events[0].tenantId).toBe(TENANT.toUpperCase());
  });

  it('rejects the whole batch with 403 when one event is for another tenant', () => {
    const run = () =>
      service.ingest(TENANT, 'norse-web', [
        cacheHit(),
        cacheHit({ tenantId: '00000000-0000-4000-8000-000000000000' }),
      ]);
    expect(run).toThrow(ForbiddenException);
    expect(loggedEvents(debug)).toHaveLength(0);
  });

  it.each([
    ['an unknown event name', { event: 'page_view' }],
    ['a search Norse-API answered', { servedFrom: 'norse_api' }],
    ['a resource_fetch', { event: 'resource_fetch' }],
  ])('rejects %s with 400', (_name, overrides) => {
    expect(
      messagesOf(() =>
        service.ingest(TENANT, 'norse-web', [cacheHit(overrides)]),
      ),
    ).toEqual([
      expect.stringMatching(/^events\[0\]\.event: not accepted here/),
    ]);
  });

  it('leaves out only the events that break their contract, naming the field, and queues the rest', async () => {
    const result = await ingest(TENANT, 'norse-web', [
      cacheHit(),
      cacheHit({ requestId: '01a2ee42-cddc-7dde-a1dd-0ba00ab4946b' }),
      cacheHit({ page: '1' }),
    ]);
    expect(result.rejected).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^events\[1\]\.requestId: /),
        expect.stringMatching(/^events\[2\]\.page: /),
      ]),
    );
    expect(result.rejected.some((m) => m.startsWith('events[0]'))).toBe(false);
    expect(queued(queue)).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Analytics events left out: 2 of 3'),
    );
  });

  it('rejects the batch with 400 when no event keeps its contract', () => {
    const messages = messagesOf(() =>
      service.ingest(TENANT, 'norse-web', [
        cacheHit({ page: '1' }),
        cacheHit({ limit: 'x' }),
      ]),
    );
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^events\[0\]\.page: /),
        expect.stringMatching(/^events\[1\]\.limit: /),
      ]),
    );
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('rejects a missing tenantId as a contract error', () => {
    expect(() =>
      service.ingest(TENANT, 'norse-web', [cacheHit({ tenantId: undefined })]),
    ).toThrow(BadRequestException);
  });

  describe('visit_link', () => {
    const VISITOR_ID = '01a2ee40-1a2b-7c3d-8e4f-5a6b7c8d9e99';
    /** A visit_link as Norse posts it: the raw visitorId, and the userCoordinates Norse adds to every event. */
    const visitLink = (overrides: Record<string, unknown> = {}) => {
      const event: Record<string, unknown> = {
        ...fixture('visit_link'),
        tenantId: TENANT,
        visitorId: VISITOR_ID,
        isNewVisitor: true,
        userCoordinates: [-120.5059, 46.6021],
      };
      delete event.ts;
      delete event.consumerId;
      delete event.visitorHash;
      delete event.keyVersion;
      return { ...event, ...overrides };
    };

    afterEach(() => {
      hashService = visitorHashService('3');
    });

    it('stores the HMAC of the visitorId with its key version, never the raw id or a place', async () => {
      const result = await ingest(TENANT, 'norse-web', [visitLink()]);
      expect(result.rejected).toEqual([]);
      const [stored] = queued(queue);
      expect(stored).toMatchObject({
        event: 'visit_link',
        keyVersion: 3,
        isNewVisitor: true,
        visitorHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
      expect(stored).not.toHaveProperty('visitorId');
      expect(stored).not.toHaveProperty('userCoordinates');
      expect(stored).not.toHaveProperty('userPlace');
      expect(JSON.stringify(queued(queue))).not.toContain(VISITOR_ID);
      expect(JSON.stringify(loggedEvents(debug))).not.toContain(VISITOR_ID);
      expect(userPlace).not.toHaveBeenCalled();
      expect(contractErrors(VisitLinkEventDto, stored)).toEqual([]);
    });

    it('gives the same hash for the same visitor, in any case of the id', async () => {
      await ingest(TENANT, 'norse-web', [
        visitLink(),
        visitLink({
          eventId: '01a2ee40-1a2b-7c3d-8e4f-5a6b7c8d9e13',
          visitorId: VISITOR_ID.toUpperCase(),
        }),
      ]);
      const [first, second] = queued(queue);
      expect(first.visitorHash).toBe(second.visitorHash);
    });

    it.each([
      ['alone', 0],
      ['with another event', 1],
    ])(
      'skips it without a word while no HMAC key is configured (%s): 202, nothing rejected',
      async (_name, others) => {
        hashService = visitorHashService(null);
        const module = await Test.createTestingModule({
          providers: [
            AnalyticsIngestService,
            { provide: SearchPlaceService, useValue: { place, userPlace } },
            { provide: AnalyticsEventQueue, useFactory: () => queue },
            { provide: VisitorHashService, useFactory: () => hashService },
          ],
        }).compile();
        const result = module
          .get(AnalyticsIngestService)
          .ingest(
            TENANT,
            'norse-web',
            [visitLink(), ...(others ? [cacheHit()] : [])],
            (task) => {
              deferred.push(task());
            },
          );
        await Promise.all(deferred);
        expect(result.rejected).toEqual([]);
        expect(queued(queue)).toHaveLength(others);
      },
    );

    it.each([
      ['a visitorId that is not a UUIDv7', { visitorId: 'device-1' }],
      ['a stored visitorHash sent by Norse', { visitorHash: 'f'.repeat(64) }],
      ['a keyVersion sent by Norse', { keyVersion: 1 }],
      ['no isNewVisitor', { isNewVisitor: undefined }],
    ])(
      'leaves out %s, naming the field and never the value',
      (_name, overrides) => {
        const messages = messagesOf(() =>
          service.ingest(TENANT, 'norse-web', [visitLink(overrides)]),
        );
        expect(messages.length).toBeGreaterThan(0);
        expect(messages.join(' ')).not.toContain('device-1');
        expect(queue.enqueue).not.toHaveBeenCalled();
      },
    );
  });

  describe('browser events', () => {
    /** A browser event as Norse posts it: the stored fixture without the server's fields and userPlace. */
    const browser = (
      name: string,
      overrides: Record<string, unknown> = {},
    ): Record<string, unknown> => {
      const event: Record<string, unknown> = {
        ...fixture(name),
        tenantId: TENANT,
        userCoordinates: [-120.5059, 46.6021],
      };
      delete event.ts;
      delete event.consumerId;
      delete event.userPlace;
      return { ...event, ...overrides };
    };
    const YAKIMA = {
      zip: '98902',
      city: 'Yakima',
      county: 'Yakima',
      countyFips: '53077',
      state: 'WA',
    };

    it.each([
      'resource_viewed.search-card',
      'phone_click.search-card',
      'favorite_add_to_list',
      'language_switch',
      'safe_exit_click',
      'callout_click',
      'alert_click',
      'search_step.options-shown',
      'search_step.confirmed',
      'search_step.dismissed',
      'search_step.query-edited',
      'search_step.prediction-failed',
    ])('queues %s with userPlace, never userCoordinates', async (name) => {
      userPlace.mockResolvedValue(YAKIMA);
      await ingest(TENANT, 'norse-web', [browser(name)]);

      expect(userPlace).toHaveBeenCalledWith([-120.51, 46.6]);
      const [event] = queued(queue);
      expect(event.userPlace).toEqual(YAKIMA);
      expect(event).not.toHaveProperty('userCoordinates');
      expect(event.consumerId).toBe('norse-web');
      expect(event.event).toBe(fixture(name).event);
    });

    it('stores userPlace null without coordinates or when nothing is found', async () => {
      await ingest(TENANT, 'norse-web', [
        browser('phone_click.search-card', { userCoordinates: null }),
        browser('language_switch'),
      ]);
      expect(queued(queue).map((event) => event.userPlace)).toEqual([
        null,
        null,
      ]);
      expect(userPlace).toHaveBeenCalledTimes(1);
    });

    it('geocodes each visitor point once per batch', async () => {
      userPlace.mockResolvedValue(YAKIMA);
      await ingest(TENANT, 'norse-web', [
        browser('resource_viewed.search-card'),
        browser('phone_click.search-card', {
          userCoordinates: [-120.5061, 46.6019],
        }),
        browser('language_switch', { userCoordinates: [-122.33, 47.61] }),
      ]);
      expect(userPlace.mock.calls).toEqual([
        [[-120.51, 46.6]],
        [[-122.33, 47.61]],
      ]);
      expect(queued(queue)).toHaveLength(3);
    });

    it('takes a mixed batch of cache hits and browser events', async () => {
      await ingest(TENANT, 'norse-web', [
        cacheHit(),
        browser('search_step.confirmed'),
      ]);
      expect(queued(queue).map((event) => event.event)).toEqual([
        'search',
        'search_step',
      ]);
    });

    it('rejects a userPlace sent by Norse, bad coordinates and contract errors, naming the field', () => {
      const messages = messagesOf(() =>
        service.ingest(TENANT, 'norse-web', [
          browser('phone_click.search-card', { userPlace: YAKIMA }),
          browser('phone_click.search-card', { userCoordinates: [1] }),
          browser('phone_click.search-card', { placement: 'map' }),
          browser('resource_viewed.search-card', { sessionId: null }),
          browser('search_step.skipped', { step: 'question_shown' }),
        ]),
      );
      expect(messages).toEqual(
        expect.arrayContaining([
          'events[0].userPlace: set by Norse-API from userCoordinates',
          expect.stringMatching(/^events\[1\]\.userCoordinates: /),
          expect.stringMatching(/^events\[2\]\.placement: /),
          expect.stringMatching(/^events\[3\]\.sessionId: /),
          expect.stringMatching(/^events\[4\]\.event: not accepted here/),
        ]),
      );
      expect(queue.enqueue).not.toHaveBeenCalled();
    });

    it('rejects a NUL character in any string, at any depth, before the contract', () => {
      const messages = messagesOf(() =>
        service.ingest(TENANT, 'norse-web', [
          browser('alert_click', { title: 'a\u0000b' }),
          browser('search_step.confirmed', {
            selectedCodes: ['N-FOD-01', 'N-\u0000'],
          }),
          cacheHit({ query: 'food\u0000' }),
        ]),
      );
      expect(messages).toEqual([
        'events[0].title: contains a NUL character',
        'events[1].selectedCodes[1]: contains a NUL character',
        'events[2].query: contains a NUL character',
      ]);
      expect(queue.enqueue).not.toHaveBeenCalled();
    });

    it('a failed lookup never stops the batch: the event goes with userPlace null', async () => {
      userPlace.mockRejectedValueOnce(new Error('opencage down'));
      await ingest(TENANT, 'norse-web', [
        browser('phone_click.search-card'),
        browser('language_switch', { userCoordinates: null }),
      ]);
      expect(
        queued(queue).map(({ event, userPlace }) => [event, userPlace]),
      ).toEqual([
        ['phone_click', null],
        ['language_switch', null],
      ]);
    });
  });
});
