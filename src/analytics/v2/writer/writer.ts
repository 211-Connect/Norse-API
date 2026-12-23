import { Job, UnrecoverableError } from 'bullmq';
import { DatabaseError, Pool } from 'pg';
import { ANALYTICS_EVENT_NAMES } from '../../contract/analytics-event.constants';
import { log } from './log';
import * as metrics from './metrics';
import { Event } from './rows';
import { InsertCounts, storeEvents } from './store';

/** Events per transaction; Norse-API sends at most 50 per job. */
export const CHUNK = 50;
const RETRY_FIRST_MS = 1_000;
const RETRY_MAX_MS = 60_000;

export type WriterJob = Pick<Job, 'id' | 'data'>;

/**
 * The delay before the next try of a failed job: 1 s doubling to 60 s. The worker's
 * backoffStrategy; Norse-API sets the job's attempts.
 */
export function retryDelayMs(attemptsMade: number): number {
  return Math.min(RETRY_FIRST_MS * 2 ** (attemptsMade - 1), RETRY_MAX_MS);
}

/**
 * An error caused by the data of the events, which no retry can fix: the database refuses a
 * value (SQLSTATE classes 22, 23, 54) or the driver cannot send it. Anything else (connection
 * lost, database restarting, a missing grant) may pass on a retry.
 */
export function isEventError(
  error: unknown,
): error is DatabaseError | TypeError | RangeError {
  if (error instanceof DatabaseError) {
    return ['22', '23', '54'].includes(error.code?.slice(0, 2) ?? '');
  }
  return error instanceof TypeError || error instanceof RangeError;
}

/** An error's message, never a database error's detail, which would show the row. */
export function errorMessage(error: unknown): string {
  if (error instanceof DatabaseError) {
    return `database ${error.code}: ${error.message.slice(0, 200)}`;
  }
  if (error instanceof Error) {
    return `${error.name}: ${error.message.slice(0, 200)}`;
  }
  return String(error).slice(0, 200);
}

/** Stores the jobs' events; what happens to a failed job is in the README. */
export class Writer {
  constructor(private readonly pool: Pool) {}

  /** BullMQ processor. One call is one try of the job. */
  async process(job: WriterJob): Promise<InsertCounts> {
    const events = jobEvents(job.data);
    const total: InsertCounts = { inserted: 0, duplicates: 0 };
    const client = await this.pool.connect();
    try {
      for (let start = 0; start < events.length; start += CHUNK) {
        const counts = await storeEvents(
          client,
          events.slice(start, start + CHUNK),
        );
        total.inserted += counts.inserted;
        total.duplicates += counts.duplicates;
      }
      client.release();
    } catch (error) {
      // A connection that may be broken is dropped, not given back to the pool.
      const broken =
        error instanceof Error && !(error instanceof DatabaseError);
      client.release(broken ? error : undefined);
      if (!isEventError(error)) throw error;
      if (!(error instanceof DatabaseError)) {
        // Could be a bug in rows.ts rather than in the events: keep the stack.
        log.error(`events refused by the driver: ${error.stack}`);
      }
      throw new UnrecoverableError(`events refused: ${errorMessage(error)}`);
    }
    metrics.events.inc({ outcome: 'inserted' }, total.inserted);
    metrics.events.inc({ outcome: 'duplicate' }, total.duplicates);
    return total;
  }
}

const KNOWN_EVENTS: readonly unknown[] = ANALYTICS_EVENT_NAMES;

/**
 * The job's events. One with an unknown `event` would go to no table and be lost without a
 * trace, so it fails the job instead.
 */
function jobEvents(data: unknown): Event[] {
  const events = (data as { events?: unknown } | null)?.events;
  if (!Array.isArray(events)) {
    throw new UnrecoverableError('job data has no events list');
  }
  const i = events.findIndex(
    (event) => !KNOWN_EVENTS.includes((event as Event | null)?.event),
  );
  if (i >= 0) {
    const name = String((events[i] as Event | null)?.event).slice(0, 50);
    throw new UnrecoverableError(`event ${i}: unknown event: "${name}"`);
  }
  return events as Event[];
}
