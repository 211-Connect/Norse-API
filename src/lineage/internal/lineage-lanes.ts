import type { LineageWarehouse } from './lineage.ports';

/**
 * Priority lanes for the lineage reader's Snowflake queries (ADR 0039 decision 9, ISS-3000).
 *
 * A caller picks its lane with the `x-lineage-lane` header: `interactive` (ServiceNet, a person
 * is waiting) or `bulk` (Dagster, the default). Every Snowflake query takes one of a fixed number
 * of slots; a freed slot goes to the oldest interactive query first, then the oldest bulk query.
 * Lanes are per process, so each Norse-API pod has its own.
 *
 * Before any of that, a whole provenance request must be admitted: each lane runs at most
 * `requests` of them at once per process, and another is refused at once (measured on dev
 * 2026-12-13: concurrent batches share a fixed throughput, so past it they all slow down
 * together and all miss the gateway's timeout; refusing early keeps the ones admitted fast).
 *
 * A query that finds its lane's queue full, or waits longer than the limit, is
 * LineageSaturatedError: a 429 for the whole request with Retry-After, which callers treat as
 * Lineage Unavailable (never stored). Cells answered before it are already cached, so the retry
 * is cheap. Interactive has strict priority, so a busy interactive lane can starve bulk, which then
 * answers 429 and retries; that is the intended order.
 */
export const LINEAGE_LANES = ['interactive', 'bulk'] as const;
export type LineageLane = (typeof LINEAGE_LANES)[number];

export const LINEAGE_LANE_HEADER = 'x-lineage-lane';

export interface LaneLimits {
  /** Whole provenance requests running at once, per lane; one more is refused at once. */
  requests: Record<LineageLane, number>;
  /** Snowflake queries in flight at once (the connection pool's size). */
  slots: number;
  /** Queries allowed to wait, per lane. */
  queue: Record<LineageLane, number>;
  /** Longest a query may wait for a slot. */
  maxWaitMs: number;
  /** Retry-After on a 429. */
  retryAfterSeconds: number;
}

/** A lane is full: answer 429 with Retry-After; never stored, never shown as a refusal. */
export class LineageSaturatedError extends Error {
  constructor(
    readonly lane: LineageLane,
    readonly retryAfterSeconds: number,
  ) {
    super(`lineage ${lane} lane is full`);
  }
}

interface Waiter {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class LineageLanes {
  private active = 0;
  private readonly waiting: Record<LineageLane, Waiter[]> = {
    interactive: [],
    bulk: [],
  };

  private readonly admitted: Record<LineageLane, number> = {
    interactive: 0,
    bulk: 0,
  };

  constructor(readonly limits: LaneLimits) {}

  /**
   * Runs a whole request if its lane has room, else throws LineageSaturatedError at once (no
   * queue: the caller waits Retry-After instead of holding a connection open).
   */
  async admit<T>(lane: LineageLane, fn: () => Promise<T>): Promise<T> {
    if (this.admitted[lane] >= this.limits.requests[lane]) {
      throw this.saturated(lane);
    }
    this.admitted[lane]++;
    try {
      return await fn();
    } finally {
      this.admitted[lane]--;
    }
  }

  /** Requests running now, per lane. For tests and logs. */
  running(): Record<LineageLane, number> {
    return { ...this.admitted };
  }

  /** Runs `fn` once a slot is free; releases the slot however `fn` ends. */
  async run<T>(lane: LineageLane, fn: () => Promise<T>): Promise<T> {
    await this.acquire(lane);
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  /** For tests and logs. */
  snapshot() {
    return {
      active: this.active,
      interactive: this.waiting.interactive.length,
      bulk: this.waiting.bulk.length,
    };
  }

  private acquire(lane: LineageLane): Promise<void> {
    const queued = this.waiting.interactive.length + this.waiting.bulk.length;
    if (this.active < this.limits.slots && queued === 0) {
      this.active++;
      return Promise.resolve();
    }
    if (this.waiting[lane].length >= this.limits.queue[lane]) {
      return Promise.reject(this.saturated(lane));
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const queue = this.waiting[lane];
          const at = queue.indexOf(waiter);
          if (at >= 0) queue.splice(at, 1);
          reject(this.saturated(lane));
        }, this.limits.maxWaitMs),
      };
      waiter.timer.unref?.();
      this.waiting[lane].push(waiter);
    });
  }

  /** Hands the slot straight to the next waiter, interactive first. */
  private release(): void {
    const next = this.waiting.interactive.shift() ?? this.waiting.bulk.shift();
    if (next) {
      clearTimeout(next.timer);
      next.resolve();
    } else {
      this.active--;
    }
  }

  private saturated(lane: LineageLane): LineageSaturatedError {
    return new LineageSaturatedError(lane, this.limits.retryAfterSeconds);
  }
}

/** The warehouse with every query taking a slot in `lane`. */
export function gatedWarehouse(
  warehouse: LineageWarehouse,
  lanes: LineageLanes,
  lane: LineageLane,
): LineageWarehouse {
  return {
    writerSchema: (id) => lanes.run(lane, () => warehouse.writerSchema(id)),
    stagingRow: (schema, table, id) =>
      lanes.run(lane, () => warehouse.stagingRow(schema, table, id)),
    translationRow: (schema, table, parentColumn, parentId, locale) =>
      lanes.run(lane, () =>
        warehouse.translationRow(schema, table, parentColumn, parentId, locale),
      ),
    rowLineage: (schema, id) =>
      lanes.run(lane, () => warehouse.rowLineage(schema, id)),
    latestRun: (schema) => lanes.run(lane, () => warehouse.latestRun(schema)),
    sourceColumns: (sourceFqn) =>
      lanes.run(lane, () => warehouse.sourceColumns(sourceFqn)),
    sourceRow: (sourceFqn, keyColumn, recordId, columns) =>
      lanes.run(lane, () =>
        warehouse.sourceRow(sourceFqn, keyColumn, recordId, columns),
      ),
  };
}
