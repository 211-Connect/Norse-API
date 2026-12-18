import { UnrecoverableError } from 'bullmq';
import { DatabaseError, Pool } from 'pg';
import * as store from '../store';
import { errorMessage, isEventError, retryDelayMs, Writer } from '../writer';

function databaseError(code: string, message = 'refused'): DatabaseError {
  const error = new DatabaseError(message, 0, 'error');
  error.code = code;
  return error;
}

/** A routable event; `n` only tells events apart. */
const resourceFetch = (n = 0) => ({ event: 'resource_fetch', n });
const connectionLost = () => new Error('Connection terminated');

describe('isEventError', () => {
  it('data, integrity and limit errors are the events’ fault', () => {
    for (const code of ['22P02', '22003', '23502', '23514', '54000']) {
      expect(isEventError(databaseError(code))).toBe(true);
    }
    expect(isEventError(new TypeError('bad value'))).toBe(true);
  });

  it('connection, shutdown and grant errors may pass on a retry', () => {
    for (const code of ['08006', '57P01', '42501', '40P01']) {
      expect(isEventError(databaseError(code))).toBe(false);
    }
    expect(isEventError(connectionLost())).toBe(false);
  });
});

describe('errorMessage', () => {
  it('keeps the database message, not its detail', () => {
    const error = databaseError(
      '23514',
      'violates check constraint "search_from_cache"',
    );
    error.detail = 'Failing row contains (secret query)';
    expect(errorMessage(error)).toBe(
      'database 23514: violates check constraint "search_from_cache"',
    );
  });
});

describe('retryDelayMs', () => {
  it('doubles from 1 s up to 60 s', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 59].map(retryDelayMs)).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000,
    ]);
  });
});

describe('Writer', () => {
  let release: jest.Mock;
  let writer: Writer;
  let storeEvents: jest.SpyInstance;

  beforeEach(() => {
    release = jest.fn();
    const pool = { connect: jest.fn().mockResolvedValue({ release }) };
    writer = new Writer(pool as unknown as Pool);
    storeEvents = jest.spyOn(store, 'storeEvents');
    jest.spyOn(console, 'error').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  const job = (events: unknown[]) => ({ id: 'job-1', data: { events } });

  it('stores the events and gives the connection back', async () => {
    storeEvents.mockResolvedValue({ inserted: 1, duplicates: 1 });

    expect(
      await writer.process(job([resourceFetch(1), resourceFetch(2)])),
    ).toEqual({ inserted: 1, duplicates: 1 });
    expect(release).toHaveBeenCalledWith();
  });

  it('a job without an events list fails without retries', async () => {
    await expect(
      writer.process({ id: 'job-1', data: { nope: 1 } }),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('an unknown event fails the job without retries', async () => {
    await expect(
      writer.process(job([resourceFetch(), { event: 'click' }])),
    ).rejects.toThrow(
      new UnrecoverableError('event 1: unknown event: "click"'),
    );
    expect(storeEvents).not.toHaveBeenCalled();
  });

  it('events the database refuses fail the job without retries', async () => {
    storeEvents.mockRejectedValue(
      databaseError('23514', 'violates check constraint "x"'),
    );

    await expect(writer.process(job([resourceFetch()]))).rejects.toThrow(
      new UnrecoverableError(
        'events refused: database 23514: violates check constraint "x"',
      ),
    );
    expect(release).toHaveBeenCalledWith(undefined);
  });

  it('logs the stack when the driver refuses the events', async () => {
    storeEvents.mockRejectedValue(new TypeError('bad value'));

    await expect(writer.process(job([resourceFetch()]))).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('TypeError: bad value\n    at'),
    );
  });

  it('an outage fails the try, so BullMQ tries the job again', async () => {
    storeEvents.mockRejectedValue(connectionLost());

    const error = await writer.process(job([resourceFetch()])).catch((e) => e);

    expect(error).not.toBeInstanceOf(UnrecoverableError);
    // The failed connection is dropped, not given back to the pool.
    expect(release.mock.calls[0][0]).toBeInstanceOf(Error);
  });
});
