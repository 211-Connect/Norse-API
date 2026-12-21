import { DatabaseError, PoolClient } from 'pg';
import { storeEvents } from '../store';
import { isEventError } from '../writer';

describe('storeEvents', () => {
  it('a failed ROLLBACK is not an event error, so the connection is dropped', async () => {
    const refused = new DatabaseError('refused', 0, 'error');
    refused.code = '23514';
    const query = jest.fn((sql: string) => {
      if (sql === 'BEGIN') return Promise.resolve({ rowCount: 0 });
      if (sql === 'ROLLBACK')
        return Promise.reject(new Error('Connection terminated'));
      return Promise.reject(refused);
    });

    const error: unknown = await storeEvents(
      { query } as unknown as PoolClient,
      [{ event: 'resource_fetch' }],
    ).catch((e: unknown) => e);

    expect(error).not.toBe(refused);
    expect(isEventError(error)).toBe(false);
  });
});
