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
import { AnalyticsIngestService } from './analytics-ingest.service';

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

  beforeEach(async () => {
    queue = { enqueue: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        AnalyticsIngestService,
        { provide: AnalyticsEventQueue, useFactory: () => queue },
      ],
    }).compile();
    service = moduleRef.get(AnalyticsIngestService);
    debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  it('logs every event of a valid batch, with ts and consumerId set by the server', () => {
    const before = Date.now();
    service.ingest(TENANT, 'norse-web', [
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

  it('compares the tenant case-insensitively and logs the x-tenant-id value', () => {
    service.ingest(TENANT.toUpperCase(), 'norse-web', [cacheHit()]);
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
    ['an unknown event name', { event: 'resource_viewed' }],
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

  it('rejects the whole batch with 400 when one event breaks its contract, naming the field', () => {
    const messages = messagesOf(() =>
      service.ingest(TENANT, 'norse-web', [
        cacheHit(),
        cacheHit({ query: 'food' }),
        cacheHit({ page: '1' }),
      ]),
    );
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^events\[1\]\.query: /),
        expect.stringMatching(/^events\[2\]\.page: /),
      ]),
    );
    expect(messages.some((m) => m.startsWith('events[0]'))).toBe(false);
    expect(loggedEvents(debug)).toHaveLength(0);
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('rejects a missing tenantId as a contract error', () => {
    expect(() =>
      service.ingest(TENANT, 'norse-web', [cacheHit({ tenantId: undefined })]),
    ).toThrow(BadRequestException);
  });
});
