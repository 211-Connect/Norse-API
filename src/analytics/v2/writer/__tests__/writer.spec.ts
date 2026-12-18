import { UnrecoverableError } from 'bullmq';
import { DatabaseError, Pool } from 'pg';
import * as metrics from '../metrics';
import * as store from '../store';

import { describe as describeError, isEventError, Writer } from '../writer';

const RATE_LIMIT_ERROR = 'bullmq:rateLimitExceeded';

function dbError(code: string, message = 'refused'): DatabaseError {
  const error = new DatabaseError(message, 0, 'error');
  error.code = code;
  return error;
}

const fetchEvent = (i = 0) => ({ event: 'resource_fetch', n: i });

describe('isEventError', () => {
  it('data, integrity and limit errors are the events’ fault', () => {
    for (const code of ['22P02', '22003', '23502', '23514', '54000']) {
      expect(isEventError(dbError(code))).toBe(true);
    }
    expect(isEventError(new TypeError('bad value'))).toBe(true);
  });

  it('connection, shutdown and grant errors may pass on a retry', () => {
    for (const code of ['08006', '57P01', '42501', '40P01']) {
      expect(isEventError(dbError(code))).toBe(false);
    }
    expect(isEventError(new Error('Connection terminated'))).toBe(false);
  });

  it('the reason keeps the database message, not its detail', () => {
    const error = dbError(
      '23514',
      'violates check constraint "search_from_cache"',
    );
    error.detail = 'Failing row contains (secret query)';
    expect(describeError(error)).toBe(
      'database 23514: violates check constraint "search_from_cache"',
    );
  });
});

describe('Writer', () => {
  let release: jest.Mock;
  let deadLetters: { add: jest.Mock };
  let limiter: { rateLimit: jest.Mock };
  let writer: Writer;
  let storeEvents: jest.SpyInstance;

  beforeEach(() => {
    release = jest.fn();
    deadLetters = { add: jest.fn().mockResolvedValue(undefined) };
    limiter = { rateLimit: jest.fn().mockResolvedValue(undefined) };
    const pool = { connect: jest.fn().mockResolvedValue({ release }) };
    writer = new Writer(pool as unknown as Pool, deadLetters, limiter, 1_000);
    storeEvents = jest.spyOn(store, 'storeEvents');
    jest.spyOn(console, 'error').mockImplementation();
    jest.spyOn(console, 'warn').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  const outage = () => new Error('Connection terminated');
  const rateLimited = (id: string) =>
    expect(
      writer.process({ id, data: { events: [fetchEvent()] } }),
    ).rejects.toThrow(RATE_LIMIT_ERROR);

  it('a job without an events list fails at once, without retries', async () => {
    await expect(
      writer.process({ id: '7', data: { nope: 1 } }),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(limiter.rateLimit).not.toHaveBeenCalled();
    expect(deadLetters.add).not.toHaveBeenCalled();
  });

  it('an unknown event is a dead letter, the rest is stored', async () => {
    storeEvents.mockResolvedValue({ inserted: 1, duplicates: 0 });

    const result = await writer.process({
      id: '8',
      data: { events: [fetchEvent(), { event: 'click' }] },
    });

    expect(result).toEqual({ inserted: 1, duplicates: 0, dead: 1 });
    expect(deadLetters.add.mock.calls[0][1].reason).toBe(
      'unknown event: "click"',
    );
  });

  it('an event the database refuses is split out, the others are stored', async () => {
    storeEvents
      .mockRejectedValueOnce(dbError('23514'))
      .mockResolvedValueOnce({ inserted: 1, duplicates: 0 })
      .mockRejectedValueOnce(dbError('23514', 'violates check constraint "x"'));

    const result = await writer.process({
      id: '9',
      data: { events: [fetchEvent(1), fetchEvent(2)] },
    });

    expect(result).toEqual({ inserted: 1, duplicates: 0, dead: 1 });
    expect(deadLetters.add).toHaveBeenCalledWith(
      'dead',
      {
        event: fetchEvent(2),
        reason: 'database 23514: violates check constraint "x"',
        jobId: '9',
      },
      { jobId: '9-0' },
    );
  });

  it('an outage pauses the queue and gives the job back without using an attempt', async () => {
    storeEvents.mockRejectedValueOnce(outage());

    await rateLimited('10');

    expect(limiter.rateLimit).toHaveBeenCalledWith(1_000);
    // The failed connection is dropped, not given back to the pool.
    expect(release.mock.calls[0][0]).toBeInstanceOf(Error);
  });

  it('the pause doubles up to 60 s and starts again after a stored job', async () => {
    storeEvents.mockRejectedValue(outage());
    for (let i = 0; i < 8; i++) await rateLimited(`11-${i}`);
    expect(limiter.rateLimit.mock.calls.map(([ms]) => ms)).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000,
    ]);

    storeEvents.mockResolvedValue({ inserted: 1, duplicates: 0 });
    await writer.process({ id: '12', data: { events: [fetchEvent()] } });
    storeEvents.mockRejectedValue(outage());
    await rateLimited('13');
    expect(limiter.rateLimit).toHaveBeenLastCalledWith(1_000);
  });

  it('a failure to send a dead letter pauses the queue too', async () => {
    storeEvents.mockResolvedValue({ inserted: 0, duplicates: 0 });
    deadLetters.add.mockRejectedValueOnce(new Error('Redis down'));

    await expect(
      writer.process({ id: '14', data: { events: [{ event: 'click' }] } }),
    ).rejects.toThrow(RATE_LIMIT_ERROR);
  });

  it('counts events stored before a failure in a later chunk', async () => {
    const events = Array.from({ length: 60 }, (_, i) => fetchEvent(i));
    const inserted = jest.spyOn(metrics.events, 'inc');
    storeEvents
      .mockResolvedValueOnce({ inserted: 50, duplicates: 0 })
      .mockRejectedValueOnce(outage());

    await expect(
      writer.process({ id: '15', data: { events } }),
    ).rejects.toThrow(RATE_LIMIT_ERROR);
    expect(inserted).toHaveBeenCalledWith({ outcome: 'inserted' }, 50);
  });
});
