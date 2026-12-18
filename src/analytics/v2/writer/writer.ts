import { UnrecoverableError, Worker } from 'bullmq';
import { DatabaseError, Pool } from 'pg';
import { log } from './log';
import { Event, InvalidEvent, parseEvent } from './contract';
import * as metrics from './metrics';
import { Stored, storeEvents } from './store';

/** Events per transaction; Norse-API sends at most 50 per job. */
export const CHUNK = 50;
/** The longest pause of the queue after a failed try. */
export const PAUSE_MAX_MS = 60_000;

export interface JobLike {
  id?: string;
  data: unknown;
}

export interface DeadLetters {
  add(name: string, data: unknown, opts: { jobId: string }): Promise<unknown>;
}

/** Pauses the whole queue: BullMQ's worker.rateLimit. */
export interface Limiter {
  rateLimit(ms: number): Promise<void>;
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
  private pause: number;

  constructor(
    private readonly pool: Pool,
    private readonly deadLetters: DeadLetters,
    private readonly limiter: Limiter,
    private readonly pauseStartMs = 1_000,
  ) {
    this.pause = pauseStartMs;
  }

  /**
   * BullMQ processor.
   *
   * An error in the events' data is handled inside: the batch is split and the refused event
   * goes to the dead-letter queue. A job without an events list fails at once
   * (UnrecoverableError). Any other error (database or Redis down, a missing grant) pauses the
   * whole queue (BullMQ's rate limit), from 1 s doubling to 60 s, and gives the job back to
   * the queue without using one of its attempts; it is tried again after the pause, for as
   * long as the outage lasts, while `analytics_writer_queue_lag_seconds` grows.
   * A retry is safe: stored events come back as duplicates, dead letters keep their ids.
   */
  async process(
    job: JobLike,
  ): Promise<{ inserted: number; duplicates: number; dead: number }> {
    const stored: Stored = { inserted: 0, duplicates: 0 };
    let outcome: Outcome;
    try {
      outcome = await this.handle(job.data, stored);
      await this.sendDead(job, outcome.dead);
    } catch (error) {
      if (error instanceof UnrecoverableError) {
        log.error(`job ${job.id} failed: ${error.message}`);
        throw error;
      }
      // What this try stored is counted now; the next try finds it as duplicates.
      metrics.events.inc({ outcome: 'inserted' }, stored.inserted);
      metrics.events.inc({ outcome: 'duplicate' }, stored.duplicates);
      metrics.jobs.inc({ outcome: 'retried' });
      log.error(
        `job ${job.id} failed, queue paused for ${this.pause / 1000} s: ${describe(error)}`,
      );
      await this.limiter.rateLimit(this.pause);
      this.pause = Math.min(this.pause * 2, PAUSE_MAX_MS);
      throw Worker.RateLimitError();
    }
    this.pause = this.pauseStartMs;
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

  /** Stores the job's events. Adds what it stored to `stored`. */
  async handle(
    data: unknown,
    stored: Stored = { inserted: 0, duplicates: 0 },
  ): Promise<Outcome> {
    const outcome: Outcome = { stored, dead: [], split: false };
    const raw = (data as { events?: unknown } | null)?.events;
    if (!Array.isArray(raw)) {
      throw new UnrecoverableError('job data has no events list');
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
