import { DatabaseError, Pool } from 'pg';
import { log } from './log';
import { Event, InvalidEvent, parseEvent } from './contract';
import * as metrics from './metrics';
import { Stored, storeEvents } from './store';

/** Events per transaction; Norse-API sends at most 50 per job. */
export const CHUNK = 50;
/** Tries per job inside the writer before BullMQ gets the error. */
export const TRIES = 8;
export const PAUSE_MAX_MS = 60_000;

export interface JobLike {
  id?: string;
  data: unknown;
}

export interface DeadLetters {
  add(name: string, data: unknown, opts: { jobId: string }): Promise<unknown>;
}

export interface Dead {
  event: unknown;
  reason: string;
}

export interface Outcome {
  stored: Stored;
  dead: Dead[];
  split: boolean;
}

/**
 * An error caused by the data of the events, which no retry can fix: the database refuses a
 * value (SQLSTATE classes 22, 23, 54) or the driver cannot send it. Anything else (connection
 * lost, database restarting, a missing grant) may pass on a retry.
 */
export function isEventError(error: unknown): boolean {
  if (error instanceof DatabaseError) {
    return ['22', '23', '54'].includes(error.code?.slice(0, 2) ?? '');
  }
  return error instanceof TypeError || error instanceof RangeError;
}

export class Writer {
  private readonly stop = new AbortController();

  constructor(
    private readonly pool: Pool,
    private readonly deadLetters: DeadLetters,
    private readonly pauseStartMs = 1_000,
  ) {}

  get stopping(): boolean {
    return this.stop.signal.aborted;
  }

  /** Ends the pause between tries at once; the current try still finishes. */
  stopNow(): void {
    this.stop.abort();
  }

  /**
   * BullMQ processor.
   *
   * An error in the events' data is handled inside: the batch is split and the refused event
   * goes to the dead-letter queue. Any other error is retried here up to TRIES times, with
   * pauses from 1 s to 60 s (about 4 minutes in all), so a short outage does not use up the
   * job's BullMQ attempts. After that, or when the writer stops, the error goes to BullMQ,
   * which retries the job with its own attempts and then keeps it in the failed list.
   * A retry is safe: stored events come back as duplicates, dead letters keep their ids.
   */
  async process(
    job: JobLike,
  ): Promise<{ inserted: number; duplicates: number; dead: number }> {
    // Across tries, so events stored before a failure are counted.
    const stored: Stored = { inserted: 0, duplicates: 0 };
    let pause = this.pauseStartMs;
    let outcome: Outcome;
    for (let attempt = 1; ; attempt++) {
      try {
        outcome = await this.handle(job.data, stored);
        await this.sendDead(job, outcome.dead);
        break;
      } catch (error) {
        metrics.jobs.inc({ outcome: 'retried' });
        if (attempt === TRIES || this.stopping) {
          // What earlier tries stored is counted now; BullMQ's retry finds it as duplicates.
          metrics.events.inc({ outcome: 'inserted' }, stored.inserted);
          metrics.events.inc({ outcome: 'duplicate' }, stored.duplicates);
          log.error(
            `job ${job.id} failed ${attempt} times, leaving it to BullMQ: ${describe(error)}`,
          );
          throw error;
        }
        log.error(
          `job ${job.id} failed, try ${attempt} of ${TRIES}, next in ${pause / 1000} s: ${describe(error)}`,
        );
        await this.sleep(pause);
        pause = Math.min(pause * 2, PAUSE_MAX_MS);
      }
    }
    metrics.events.inc({ outcome: 'inserted' }, stored.inserted);
    metrics.events.inc({ outcome: 'duplicate' }, stored.duplicates);
    metrics.events.inc({ outcome: 'dead' }, outcome.dead.length);
    metrics.jobs.inc({ outcome: outcome.split ? 'split' : 'stored' });
    metrics.lastJob.set(Date.now() / 1000);
    return {
      inserted: stored.inserted,
      duplicates: stored.duplicates,
      dead: outcome.dead.length,
    };
  }

  /** Stores the job's events. Adds what this try stored to `stored`. */
  async handle(
    data: unknown,
    stored: Stored = { inserted: 0, duplicates: 0 },
  ): Promise<Outcome> {
    const outcome: Outcome = { stored, dead: [], split: false };
    const raw = (data as { events?: unknown } | null)?.events;
    if (!Array.isArray(raw)) {
      outcome.dead.push({ event: data, reason: 'job data has no events list' });
      return outcome;
    }
    const events: [unknown, Event][] = [];
    for (const item of raw) {
      try {
        events.push([item, parseEvent(item)]);
      } catch (error) {
        if (!(error instanceof InvalidEvent)) throw error;
        outcome.dead.push({ event: item, reason: error.reason });
      }
    }

    const client = await this.pool.connect();
    let broken: unknown;
    try {
      for (let start = 0; start < events.length; start += CHUNK) {
        const chunk = events.slice(start, start + CHUNK);
        try {
          add(
            stored,
            await storeEvents(
              client,
              chunk.map(([, e]) => e),
            ),
          );
          continue;
        } catch (error) {
          if (!isEventError(error)) throw error;
          // One event the database refuses must not block the others: store one by one.
          log.warn(
            `batch refused (${(error as { code?: string }).code ?? 'data error'}), storing events one by one`,
          );
          outcome.split = true;
        }
        for (const [item, event] of chunk) {
          try {
            add(stored, await storeEvents(client, [event]));
          } catch (error) {
            if (!isEventError(error)) throw error;
            outcome.dead.push({ event: item, reason: describe(error) });
          }
        }
      }
    } catch (error) {
      broken = error;
      throw error;
    } finally {
      // A connection that failed is dropped, not given back to the pool.
      client.release(
        broken instanceof Error && !(broken instanceof DatabaseError)
          ? broken
          : undefined,
      );
    }
    return outcome;
  }

  private async sendDead(job: JobLike, dead: Dead[]): Promise<void> {
    for (const [i, item] of dead.entries()) {
      // The id makes a retried job's dead letters replace, not repeat, the first ones.
      await this.deadLetters.add(
        'dead',
        { event: item.event, reason: item.reason, jobId: String(job.id) },
        { jobId: `${job.id}-${i}` },
      );
    }
    if (dead.length > 0) {
      const reasons = [...new Set(dead.map((d) => d.reason))]
        .sort()
        .slice(0, 3);
      log.warn(
        `job ${job.id}: ${dead.length} events sent to the dead-letter queue: ${reasons.join(' | ')}`,
      );
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      const signal = this.stop.signal;
      signal.addEventListener('abort', done, { once: true });
      function done() {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      }
    });
  }
}

function add(total: Stored, one: Stored): void {
  total.inserted += one.inserted;
  total.duplicates += one.duplicates;
}

/** The reason kept for a refused event: the database's message, never its detail (the row). */
export function describe(error: unknown): string {
  // A data error's message can quote the value (e.g. "invalid input syntax for type uuid: ...").
  if (error instanceof DatabaseError) {
    return `database ${error.code}: ${error.message.slice(0, 200)}`;
  }
  if (error instanceof Error)
    return `${error.name}: ${error.message.slice(0, 200)}`;
  return String(error).slice(0, 200);
}
