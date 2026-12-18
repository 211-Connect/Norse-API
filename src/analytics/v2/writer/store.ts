import type { PoolClient } from 'pg';
import { Event } from './event';
import { Row, tableRows } from './rows';

export interface InsertCounts {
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
): Promise<InsertCounts> {
  const counts: InsertCounts = { inserted: 0, duplicates: 0 };
  if (events.length === 0) return counts;
  await client.query('BEGIN');
  try {
    for (const { table, rows, countsEvents } of tableRows(events)) {
      if (rows.length === 0) continue;
      const inserted = await insert(client, table, rows);
      if (countsEvents) {
        counts.inserted += inserted;
        counts.duplicates += rows.length - inserted;
      }
    }
    await client.query('COMMIT');
    return counts;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      // A plain Error, not a DatabaseError: the writer drops this connection and tries again.
      throw new Error(
        `ROLLBACK failed (${String(rollbackError)}) after: ${String(error)}`,
      );
    }
    throw error;
  }
}

/** One multi-row INSERT; returns how many rows were new. */
async function insert(
  client: PoolClient,
  table: string,
  rows: Row[],
): Promise<number> {
  const columns = Object.keys(rows[0]);
  const values: unknown[] = [];
  const tuples = rows.map((row) => {
    const placeholders = columns.map((column) => {
      values.push(row[column]);
      return `$${values.length}`;
    });
    return `(${placeholders.join(', ')})`;
  });
  const result = await client.query(
    `INSERT INTO analytics.${table} (${columns.join(', ')}) VALUES ${tuples.join(', ')} ON CONFLICT DO NOTHING`,
    values,
  );
  return result.rowCount ?? 0;
}
