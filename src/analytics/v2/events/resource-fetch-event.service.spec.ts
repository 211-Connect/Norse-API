import { ConfigService } from '@nestjs/config';
import { MetricsService } from '../../../metrics/metrics.service';
import { AnalyticsRedisService } from '../analytics-redis.service';
import { AnalyticsEventQueue } from '../queue/analytics-event-queue.service';
import { EventEmitter } from 'events';
import { Logger } from '@nestjs/common';
import type { Request } from 'express';

import type { AnalyticsRequestContext } from '../context/analytics-context';
import { ResourceFetchEventService } from './resource-fetch-event.service';

const REQUEST_ID = '01934d8e-1f2a-7b3c-8d4e-5f6a7b8c9d0e';
const SEARCH_ID = '01a2ee3e-39fc-7a6e-9463-90181c53a2c2';
const TENANT_ID = 'bad518d2-c4f3-4e41-9692-17b48f2f384e';
const SAL_ID = '6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f';

/** A visitor on Norse's website who opened the third result of a search. */
const NORSE_CONTEXT: AnalyticsRequestContext = {
  consumerId: 'norse-web',
  trusted: true,
  surface: 'website',
  sessionId: '9c1e4b7a2f3d4e8b9a1c6d5e0f7a2b3c',
  websiteId: 'de2efdc0-4651-4e1a-bcc5-32da87b5d7f1',
  utmSource: null,
  referrerHost: null,
  botVerdict: 'allow',
  userCoords: null,
  searchId: SEARCH_ID,
  rank: 3,
  parentRequestId: null,
  refinementType: null,
};

/** A partner call: no Norse headers, navigation headers as given. */
const PARTNER_CONTEXT: AnalyticsRequestContext = {
  ...NORSE_CONTEXT,
  consumerId: 'partner-app',
  trusted: false,
  surface: 'api',
  sessionId: null,
  websiteId: null,
  botVerdict: null,
};

/** A request whose response has not been sent yet; `finish()` sends it. */
function pendingRequest(
  context?: AnalyticsRequestContext,
  surfaceHeader: string | null = 'website',
) {
  const res = Object.assign(new EventEmitter(), { writableFinished: false });
  const req = {
    id: REQUEST_ID,
    tenantId: TENANT_ID,
    res,
    analyticsContext: context,
    get: (name: string) =>
      name === 'x-surface' ? (surfaceHeader ?? undefined) : undefined,
  } as unknown as Request;
  return { req, finish: () => res.emit('finish') };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function loggedEvents(debug: jest.SpyInstance): Record<string, any>[] {
  return debug.mock.calls
    .map(([message]) => String(message))
    .filter((message) => message.startsWith('[analytics-event] {'))
    .map((message) => JSON.parse(message.slice('[analytics-event] '.length)));
}

const queued = (enqueue: jest.SpyInstance) =>
  enqueue.mock.calls.map(([event]) => JSON.parse(JSON.stringify(event)));

describe('ResourceFetchEventService', () => {
  let service: ResourceFetchEventService;
  let queue: AnalyticsEventQueue;
  let enqueue: jest.SpyInstance;
  let metrics: { recordAnalyticsEvents: jest.Mock };
  let debug: jest.SpyInstance;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    // The real queue checks the contract; only sending to Redis is replaced.
    metrics = { recordAnalyticsEvents: jest.fn() };
    queue = new AnalyticsEventQueue(
      new ConfigService({ analytics: { v2Enabled: true } }),
      { client: null } as unknown as AnalyticsRedisService,
      metrics as unknown as MetricsService,
    );
    enqueue = jest.spyOn(queue, 'enqueue').mockImplementation();
    service = new ResourceFetchEventService(queue);
    debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** Records, sends the response and returns the one logged event. */
  async function logged(
    context: AnalyticsRequestContext | undefined,
    outcome: 'found' | 'not_found' = 'found',
  ): Promise<Record<string, any>> {
    const { req, finish } = pendingRequest(context);
    service.record(req, SAL_ID, outcome);
    finish();
    await flush();
    const events = loggedEvents(debug);
    expect(events).toHaveLength(1);
    return events[0];
  }

  it('maps a listing opened from results and passes the contract', async () => {
    const event = await logged(NORSE_CONTEXT);

    expect(warn).not.toHaveBeenCalled();
    expect(event).toEqual({
      event: 'resource_fetch',
      eventId: REQUEST_ID,
      eventVersion: 1,
      ts: expect.any(String),
      tenantId: TENANT_ID,
      sessionId: NORSE_CONTEXT.sessionId,
      surface: 'website',
      consumerId: 'norse-web',
      requestId: REQUEST_ID,
      searchId: SEARCH_ID,
      rank: 3,
      serviceAtLocationId: SAL_ID,
      outcome: 'found',
    });
  });

  it('a deep link has no searchId and no rank', async () => {
    const event = await logged({
      ...NORSE_CONTEXT,
      searchId: null,
      rank: null,
    });

    expect(warn).not.toHaveBeenCalled();
    expect(event).toMatchObject({ searchId: null, rank: null });
  });

  it('drops a rank sent without a searchId', async () => {
    const event = await logged({ ...NORSE_CONTEXT, searchId: null, rank: 3 });

    expect(event).toMatchObject({ searchId: null, rank: null });
  });

  it('records not_found', async () => {
    const event = await logged(NORSE_CONTEXT, 'not_found');

    expect(warn).not.toHaveBeenCalled();
    expect(event.outcome).toBe('not_found');
  });

  it('a partner call keeps its navigation headers, surface api', async () => {
    const event = await logged(PARTNER_CONTEXT);

    expect(warn).not.toHaveBeenCalled();
    expect(event).toMatchObject({
      surface: 'api',
      consumerId: 'partner-app',
      sessionId: null,
      searchId: SEARCH_ID,
      rank: 3,
    });
  });

  it('without a context: surface api, nulls, still valid', async () => {
    const event = await logged(undefined);

    expect(warn).not.toHaveBeenCalled();
    expect(event).toMatchObject({
      surface: 'api',
      consumerId: null,
      sessionId: null,
      searchId: null,
      rank: null,
    });
  });

  it('logs only after the response is sent', async () => {
    const { req, finish } = pendingRequest(NORSE_CONTEXT);

    service.record(req, SAL_ID, 'found');
    await flush();
    expect(loggedEvents(debug)).toHaveLength(0);
    expect(enqueue).not.toHaveBeenCalled();

    finish();
    await flush();
    expect(loggedEvents(debug)).toHaveLength(1);
    expect(queued(enqueue)).toEqual(loggedEvents(debug));
  });

  it('does not queue an event that breaks the contract', async () => {
    const { req, finish } = pendingRequest(NORSE_CONTEXT);
    (req as { tenantId: string }).tenantId = 'not-a-uuid';

    service.record(req, SAL_ID, 'found');
    finish();
    await flush();

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'resource_fetch breaks the contract, not queued: tenantId',
      ),
    );
    expect(enqueue).not.toHaveBeenCalled();
    expect(metrics.recordAnalyticsEvents).toHaveBeenCalledWith('invalid', 1);
  });

  it("Norse's own jobs (norse-web without x-surface) give no event", async () => {
    const { req, finish } = pendingRequest(NORSE_CONTEXT, null);

    service.record(req, SAL_ID, 'found');
    finish();
    await flush();

    expect(loggedEvents(debug)).toHaveLength(0);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('a legacy Mongo _id passes the contract', async () => {
    const { req, finish } = pendingRequest(NORSE_CONTEXT);

    service.record(req, '65a1f0c2e4b0a1b2c3d4e5f6', 'found');
    finish();
    await flush();

    const events = loggedEvents(debug);
    expect(events).toHaveLength(1);
    expect(events[0].serviceAtLocationId).toBe('65a1f0c2e4b0a1b2c3d4e5f6');
  });

  it('an id of 128 characters gives an event, 129 gives none', async () => {
    const atLimit = pendingRequest(NORSE_CONTEXT);
    const tooLong = pendingRequest(NORSE_CONTEXT);

    service.record(atLimit.req, 'x'.repeat(128), 'not_found');
    service.record(tooLong.req, 'x'.repeat(129), 'not_found');
    atLimit.finish();
    tooLong.finish();
    await flush();

    const events = loggedEvents(debug);
    expect(events).toHaveLength(1);
    expect(events[0].serviceAtLocationId).toHaveLength(128);
  });

  it('never throws; a failure is a warning', () => {
    const req = {
      get analyticsContext(): never {
        throw new Error('boom');
      },
    } as unknown as Request;

    expect(() => service.record(req, SAL_ID, 'found')).not.toThrow();
    expect(warn).toHaveBeenCalledWith(
      '[analytics-event] resource_fetch event failed: Error: boom',
    );
  });
});
