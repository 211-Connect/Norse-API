import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createNodeRedisClient, Queue } from 'bullmq';
import { createClient, RedisClientType } from 'redis';

import { MetricsService } from '../../../metrics/metrics.service';
import { ResourceFetchEventDto } from '../../contract/dto/resource-fetch-event.dto';
import { SearchFromApiEventDto } from '../../contract/dto/search-event.dto';
import { fixture } from '../../contract/testing/contract-fixtures';
import { AnalyticsRedisService } from '../analytics-redis.service';
import {
  ANALYTICS_EVENTS_JOB,
  ANALYTICS_EVENTS_QUEUE,
  AnalyticsEventQueue,
  BATCH_MAX_EVENTS,
  BATCH_MAX_WAIT_MS,
  INVALID_WARN_EVERY_MS,
} from './analytics-event-queue.service';

const add = jest.fn();
const close = jest.fn().mockResolvedValue(undefined);

jest.mock('bullmq', () => {
  const actual = jest.requireActual('bullmq');
  return {
    ...actual,
    Queue: jest
      .fn()
      .mockImplementation((...args: unknown[]) =>
        process.env.ANALYTICS_V2_IT === 'true'
          ? new actual.Queue(...args)
          : { add, close, on: jest.fn() },
      ),
    createNodeRedisClient: jest.fn((client: unknown) =>
      process.env.ANALYTICS_V2_IT === 'true'
        ? actual.createNodeRedisClient(client)
        : { on: jest.fn() },
    ),
  };
});

const config = (v2Enabled: boolean) =>
  new ConfigService({ analytics: { v2Enabled } });

function setup(
  options: { enabled?: boolean; client?: { isReady: boolean } | null } = {},
) {
  const redis = {
    client: options.client === undefined ? { isReady: true } : options.client,
  } as unknown as AnalyticsRedisService;
  const metrics = { recordAnalyticsEvents: jest.fn() };
  const queue = new AnalyticsEventQueue(
    config(options.enabled ?? true),
    redis,
    metrics as unknown as MetricsService,
  );
  return { queue, metrics };
}

const events = (n: number) => Array.from({ length: n }, (_, i) => ({ i }));

describe('AnalyticsEventQueue', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    add.mockReset().mockResolvedValue({ id: '1' });
    close.mockClear();
    (Queue as unknown as jest.Mock).mockClear();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('enqueueIfValid', () => {
    const valid = () => fixture('resource_fetch.website');

    it('queues an event that passes its contract', async () => {
      const { queue, metrics } = setup();

      expect(queue.enqueueIfValid(valid(), ResourceFetchEventDto)).toBe(true);
      await jest.advanceTimersByTimeAsync(BATCH_MAX_WAIT_MS);

      expect(add).toHaveBeenCalledWith(ANALYTICS_EVENTS_JOB, {
        events: [valid()],
      });
      expect(metrics.recordAnalyticsEvents).not.toHaveBeenCalledWith(
        'invalid',
        1,
      );
    });

    it('drops, warns about and counts an event that breaks it', async () => {
      const { queue, metrics } = setup();
      const event = { ...valid(), tenantId: 'not-a-uuid' };

      expect(queue.enqueueIfValid(event, ResourceFetchEventDto)).toBe(false);
      await jest.advanceTimersByTimeAsync(BATCH_MAX_WAIT_MS);

      expect(add).not.toHaveBeenCalled();
      expect(metrics.recordAnalyticsEvents).toHaveBeenCalledWith('invalid', 1);
      expect(Logger.prototype.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          'resource_fetch breaks the contract, not queued: tenantId',
        ),
      );
    });

    it('warns once a minute per event name, counts every event', async () => {
      const { queue, metrics } = setup();
      const warn = Logger.prototype.warn as jest.Mock;
      const bad = () => ({ ...valid(), tenantId: 'not-a-uuid' });

      for (let i = 0; i < 3; i++)
        queue.enqueueIfValid(bad(), ResourceFetchEventDto);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(metrics.recordAnalyticsEvents).toHaveBeenCalledTimes(3);

      await jest.advanceTimersByTimeAsync(INVALID_WARN_EVERY_MS);
      queue.enqueueIfValid(bad(), ResourceFetchEventDto);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenLastCalledWith(
        expect.stringContaining('(2 more since the last warning)'),
      );
    });

    it('checks against the class it is given', () => {
      const { queue } = setup();

      expect(queue.enqueueIfValid(valid(), SearchFromApiEventDto)).toBe(false);
    });

    it('does nothing when Analytics V2 is off', () => {
      const { queue, metrics } = setup({ enabled: false });

      expect(queue.enqueueIfValid(valid(), ResourceFetchEventDto)).toBe(false);
      expect(metrics.recordAnalyticsEvents).not.toHaveBeenCalled();
    });
  });

  it('sends a full batch at once, as one job', async () => {
    const { queue, metrics } = setup();
    events(BATCH_MAX_EVENTS).forEach((e) => queue.enqueue(e));
    await jest.advanceTimersByTimeAsync(0);

    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith(ANALYTICS_EVENTS_JOB, {
      events: events(BATCH_MAX_EVENTS),
    });
    expect(metrics.recordAnalyticsEvents).toHaveBeenCalledWith(
      'queued',
      BATCH_MAX_EVENTS,
    );
  });

  it('sends a partial batch after BATCH_MAX_WAIT_MS', async () => {
    const { queue } = setup();
    events(3).forEach((e) => queue.enqueue(e));
    await jest.advanceTimersByTimeAsync(BATCH_MAX_WAIT_MS - 1);
    expect(add).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    expect(add).toHaveBeenCalledWith(ANALYTICS_EVENTS_JOB, {
      events: events(3),
    });
  });

  it('enqueue never waits on Redis', () => {
    add.mockReturnValue(new Promise(() => undefined));
    const { queue } = setup();
    events(BATCH_MAX_EVENTS).forEach((e) =>
      expect(queue.enqueue(e)).toBeUndefined(),
    );
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('does nothing and counts nothing with the switch off', async () => {
    const { queue, metrics } = setup({ enabled: false });
    queue.enqueue({ i: 0 });
    await queue.flush();
    expect(Queue).not.toHaveBeenCalled();
    expect(metrics.recordAnalyticsEvents).not.toHaveBeenCalled();
  });

  it.each([
    ['no ANALYTICS_REDIS_URL', null],
    ['Redis not connected', { isReady: false }],
  ])('drops at once with %s', async (_, client) => {
    const { queue, metrics } = setup({ client });
    events(2).forEach((e) => queue.enqueue(e));
    await queue.flush();
    expect(add).not.toHaveBeenCalled();
    expect(metrics.recordAnalyticsEvents).toHaveBeenCalledWith('dropped', 2);
  });

  it('drops a batch Redis refused and starts a new Queue', async () => {
    add.mockRejectedValueOnce(new Error('Connection is closed'));
    const { queue, metrics } = setup();
    queue.enqueue({ i: 0 });
    await queue.flush();
    expect(metrics.recordAnalyticsEvents).toHaveBeenCalledWith('dropped', 1);
    expect(close).toHaveBeenCalledTimes(1);

    queue.enqueue({ i: 1 });
    await queue.flush();
    expect(Queue).toHaveBeenCalledTimes(2);
    expect(metrics.recordAnalyticsEvents).toHaveBeenLastCalledWith('queued', 1);
  });

  it('sends the pending batch on shutdown', async () => {
    const { queue } = setup();
    queue.enqueue({ i: 0 });
    await queue.onModuleDestroy();
    expect(add).toHaveBeenCalledWith(ANALYTICS_EVENTS_JOB, {
      events: [{ i: 0 }],
    });
    expect(close).toHaveBeenCalled();
  });
});

// ANALYTICS_V2_IT=true runs this against the local compose analytics-redis.
const it_ = process.env.ANALYTICS_V2_IT === 'true' ? describe : describe.skip;

it_('AnalyticsEventQueue, local compose (integration)', () => {
  const url =
    process.env.ANALYTICS_REDIS_URL || 'redis://:analytics@localhost:6380';
  let redis: AnalyticsRedisService;
  let reader: Queue;
  let readerClient: RedisClientType;
  const metrics = { recordAnalyticsEvents: jest.fn() };

  beforeAll(async () => {
    const cfg = new ConfigService({
      analytics: { v2Enabled: true, redisUrl: url },
    });
    redis = new AnalyticsRedisService(cfg);
    await redis.onModuleInit();
    const deadline = Date.now() + 5_000;
    while (!redis.client?.isReady && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    readerClient = createClient({ url }) as RedisClientType;
    await readerClient.connect();
    reader = new Queue(ANALYTICS_EVENTS_QUEUE, {
      connection: createNodeRedisClient(readerClient),
      prefix: 'bull',
    });
  });

  afterAll(async () => {
    await reader.close();
    await readerClient.close();
    await redis.onApplicationShutdown();
  });

  it('puts one job per batch on analytics-events', async () => {
    const queue = new AnalyticsEventQueue(
      config(true),
      redis,
      metrics as unknown as MetricsService,
    );
    const runId = `it-${Date.now()}`;
    for (let i = 0; i < BATCH_MAX_EVENTS + 1; i++) {
      queue.enqueue({ runId, i });
    }
    await queue.onModuleDestroy();

    const mine = (await reader.getJobs(['waiting'])).filter(
      (job) => job.data?.events?.[0]?.runId === runId,
    );
    expect(mine.map((job) => job.data.events.length).sort()).toEqual([
      1,
      BATCH_MAX_EVENTS,
    ]);
    expect(mine[0].name).toBe(ANALYTICS_EVENTS_JOB);
    expect(mine[0].opts.attempts).toBe(60);
    await Promise.all(mine.map((job) => job.remove()));
  });

  it('survives a failed send: no leaked listeners, no crash on the next error', async () => {
    const queue = new AnalyticsEventQueue(
      config(true),
      redis,
      metrics as unknown as MetricsService,
    );
    const realAdd = jest.requireActual('bullmq').Queue.prototype;
    const client = redis.client!;
    const send = async (fail: boolean) => {
      const spy = fail
        ? jest
            .spyOn(realAdd, 'add')
            .mockRejectedValueOnce(new Error('Connection is closed'))
        : null;
      queue.enqueue({ i: 0 });
      await queue.flush();
      spy?.mockRestore();
    };
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();

    await send(false);
    const listeners = client.listenerCount('error');
    for (let i = 0; i < 5; i++) await send(true);
    await send(false);

    expect(client.listenerCount('error')).toBe(listeners);
    expect(() => client.emit('error', new Error('ECONNRESET'))).not.toThrow();
    expect(metrics.recordAnalyticsEvents).toHaveBeenLastCalledWith('queued', 1);
    await queue.onModuleDestroy();
    await reader.obliterate({ force: true });
  });
});
