import { DatabaseError, Pool } from 'pg';
import * as store from '../store';
import {
  describe as describeError,
  isEventError,
  TRIES,
  Writer,
} from '../writer';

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
  let writer: Writer;
  let storeEvents: jest.SpyInstance;

  beforeEach(() => {
    release = jest.fn();
    deadLetters = { add: jest.fn().mockResolvedValue(undefined) };
    const pool = { connect: jest.fn().mockResolvedValue({ release }) };
    writer = new Writer(pool as unknown as Pool, deadLetters, 1);
    storeEvents = jest.spyOn(store, 'storeEvents');
    jest.spyOn(console, 'error').mockImplementation();
    jest.spyOn(console, 'warn').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  it('a job without an events list is a dead letter', async () => {
    const result = await writer.process({ id: '7', data: { nope: 1 } });

    expect(result).toEqual({ inserted: 0, duplicates: 0, dead: 1 });
    expect(deadLetters.add).toHaveBeenCalledWith(
      'dead',
      { event: { nope: 1 }, reason: 'job data has no events list', jobId: '7' },
      { jobId: '7-0' },
    );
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

  it('an outage is retried inside the writer', async () => {
    storeEvents
      .mockRejectedValueOnce(new Error('Connection terminated'))
      .mockResolvedValueOnce({ inserted: 2, duplicates: 0 });

    const result = await writer.process({
      id: '10',
      data: { events: [fetchEvent(1), fetchEvent(2)] },
    });

    expect(result).toEqual({ inserted: 2, duplicates: 0, dead: 0 });
    expect(storeEvents).toHaveBeenCalledTimes(2);
    // The failed connection is dropped, not given back to the pool.
    expect(release.mock.calls[0][0]).toBeInstanceOf(Error);
    expect(release.mock.calls[1][0]).toBeUndefined();
  });

  it(`gives the job to BullMQ after ${TRIES} tries`, async () => {
    storeEvents.mockRejectedValue(new Error('Connection terminated'));

    await expect(
      writer.process({ id: '11', data: { events: [fetchEvent()] } }),
    ).rejects.toThrow('Connection terminated');
    expect(storeEvents).toHaveBeenCalledTimes(TRIES);
  });

  it('a stopping writer gives the job back at once', async () => {
    storeEvents.mockImplementation(() => {
      writer.stopNow();
      return Promise.reject(new Error('Connection terminated'));
    });

    await expect(
      writer.process({ id: '12', data: { events: [fetchEvent()] } }),
    ).rejects.toThrow();
    expect(storeEvents).toHaveBeenCalledTimes(1);
  });

  it('counts events stored before a failure', async () => {
    const events = Array.from({ length: 60 }, (_, i) => fetchEvent(i));
    storeEvents
      .mockResolvedValueOnce({ inserted: 50, duplicates: 0 })
      .mockRejectedValueOnce(new Error('Connection terminated'))
      .mockResolvedValueOnce({ inserted: 0, duplicates: 50 })
      .mockResolvedValueOnce({ inserted: 10, duplicates: 0 });

    const result = await writer.process({ id: '13', data: { events } });

    expect(result).toEqual({ inserted: 60, duplicates: 50, dead: 0 });
  });
});
