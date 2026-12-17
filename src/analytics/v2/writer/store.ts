import type { PoolClient } from 'pg';
import { Event } from './contract';
import { Row, tableRows } from './rows';

export interface Stored {
  inserted: number;
  duplicates: number;
}

/**
 * Stores the events in one transaction: all of them or, on any error, none.
 *
 * The writer role may only INSERT. Hence a bare ON CONFLICT DO NOTHING (a conflict target
 * needs SELECT) and no RETURNING: the number of new rows is the statement's row count.
 */
export async function storeEvents(
  client: PoolClient,
  events: Event[],
): Promise<Stored> {
  const stored: Stored = { inserted: 0, duplicates: 0 };
  if (events.length === 0) return stored;
  await client.query('BEGIN');
  try {
    for (const [table, rows] of tableRows(events)) {
      if (rows.length === 0) continue;
      const added = await insert(client, table, rows);
      if (table !== 'search_event_needs') {
        stored.inserted += added;
        stored.duplicates += rows.length - added;
      }
    }
    await client.query('COMMIT');
    return stored;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollback) {
      // Not a DatabaseError: the writer drops this connection and tries again on a new one.
      throw new Error(
        `ROLLBACK failed (${String(rollback)}) after: ${String(error)}`,
      );
    }
    throw error;
  }
}

async function insert(
  client: PoolClient,
  table: string,
  rows: Row[],
): Promise<number> {
  const columns = Object.keys(rows[0]);
  const values: unknown[] = [];
  const tuples = rows.map((row) => {
    const marks = columns.map((column) => {
      values.push(row[column]);
      return `$${values.length}`;
    });
    return `(${marks.join(', ')})`;
  });
  const result = await client.query(
    `INSERT INTO analytics.${table} (${columns.join(', ')}) VALUES ${tuples.join(', ')} ON CONFLICT DO NOTHING`,
    values,
  );
  return result.rowCount ?? 0;
}
