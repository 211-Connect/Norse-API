import { createHash } from 'crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { ConfigService } from '@nestjs/config';
import type { Cache } from 'cache-manager';
import { LRUCache } from 'lru-cache';
import { MetricsService } from 'src/metrics/metrics.service';
import type { CellResult, ProvenanceCell } from './lineage.types';
import { LineageUnavailableError } from './lineage.ports';

/** Default for lineage.workDeadlineMs: shared lineage work longer than this is abandoned. */
export const LINEAGE_WORK_DEADLINE_MS = 30_000;

/** A Redis read or write slower than this is treated as Redis being down. */
export const LINEAGE_REDIS_TIMEOUT_MS = 1_000;

class RedisTimeout extends Error {}

/** `promise`, or a rejection with `error()` once `ms` pass first. */
function within<T>(
  ms: number,
  promise: Promise<T>,
  error: () => Error,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(error()), ms);
    timer.unref?.();
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** How long each kind of entry is kept (ISS-3000). */
export const LINEAGE_CACHE_TTL_MS = {
  /** A writer's lineage epoch, in process: answers move to a new run within this. */
  epoch: 60_000,
  /** A writer's staging schema, in process. */
  writerSchema: 5 * 60_000,
  /**
   * A cell's answer, in Redis. The key holds the epoch, so a new writer run makes it
   * unreachable; the TTL bounds the window in which a run has moved the epoch but not yet
   * rewritten its column lineage (the lineage step runs after the dbt build).
   */
  cell: 6 * 60 * 60_000,
  /**
   * Refusals that can change without a new epoch: the settling ones, and id_not_translated,
   * because search_engine ids are published by the readers after the writer run.
   */
  cellSettling: 10 * 60_000,
  /** Field Lineage for a writer, in Redis; ServiceNet keeps its own 20-minute copy. */
  fieldLineage: 10 * 60_000,
} as const;

const PREFIX = 'lineage:v1';

/** The Redis key of a cell's answer under an epoch. The caller's `key` is not part of it. */
export function cellCacheKey(cell: ProvenanceCell, epoch: string): string {
  const identity = JSON.stringify([
    cell.resourceWriterId,
    cell.entityType,
    cell.record.space,
    cell.record.id,
    cell.field,
    cell.path ?? null,
    cell.shownValue,
  ]);
  const hash = createHash('sha256').update(identity).digest('hex');
  return `${PREFIX}:cell:${cell.resourceWriterId}:${epoch}:${hash}`;
}

export function fieldLineageCacheKey(
  resourceWriterId: string,
  epoch: string,
  sourcePrefix: string | null,
): string {
  return `${PREFIX}:fields:${resourceWriterId}:${epoch}:${sourcePrefix ?? ''}`;
}

/** How long a cell's answer is kept. */
export function cellTtlMs(result: CellResult): number {
  const e = result.eligibility;
  if (
    e.eligible === false &&
    (e.refusal.settles || e.refusal.reason === 'id_not_translated')
  ) {
    return LINEAGE_CACHE_TTL_MS.cellSettling;
  }
  return LINEAGE_CACHE_TTL_MS.cell;
}

/**
 * The lineage caches (ADR 0039 decision 9, ISS-3000): in-process epochs and writer schemas,
 * answers in the app Redis keyed by epoch, and coalescing of identical in-flight work. Redis
 * failing never fails a request: the answer is computed and not stored. Errors are never
 * cached, so Lineage Unavailable is never stored.
 *
 * Shared work has a deadline: past it, everyone waiting gets Lineage Unavailable and the work is
 * forgotten, so a caller who retries after a hang starts fresh instead of joining the stuck
 * work. The abandoned work may still finish in the background; its answer is then stored as
 * usual, which is harmless because it is a correct answer under its epoch.
 */
@Injectable()
export class LineageCache {
  private readonly logger = new Logger(LineageCache.name);
  private readonly epochs = new LRUCache<string, { run: string | null }>({
    max: 2_000,
    ttl: LINEAGE_CACHE_TTL_MS.epoch,
  });
  private readonly schemas = new LRUCache<string, string>({
    max: 2_000,
    ttl: LINEAGE_CACHE_TTL_MS.writerSchema,
  });
  private readonly inflight = new Map<string, Promise<unknown>>();

  private readonly deadlineMs: number;

  constructor(
    @Inject(CACHE_MANAGER) private readonly redis: Cache,
    @Optional() private readonly metrics?: MetricsService,
    @Optional() config?: ConfigService,
  ) {
    this.deadlineMs =
      config?.get<number>('lineage.workDeadlineMs') ?? LINEAGE_WORK_DEADLINE_MS;
  }

  /** A writer schema's lineage epoch, read at most once a minute per process. */
  async epoch(
    schema: string,
    load: () => Promise<string | null>,
  ): Promise<string | null> {
    const hit = this.epochs.get(schema);
    if (hit) {
      this.metrics?.recordCacheAccess('lineage-epoch', 'hit');
      return hit.run;
    }
    this.metrics?.recordCacheAccess('lineage-epoch', 'miss');
    return this.coalesce(`epoch:${schema}`, async () => {
      const run = await load();
      this.epochs.set(schema, { run });
      return run;
    });
  }

  /** A Resource Writer's staging schema; an unknown writer (null) is not remembered. */
  async writerSchema(
    resourceWriterId: string,
    load: () => Promise<string | null>,
  ): Promise<string | null> {
    const hit = this.schemas.get(resourceWriterId);
    if (hit) return hit;
    return this.coalesce(`schema:${resourceWriterId}`, async () => {
      const schema = await load();
      if (schema) this.schemas.set(resourceWriterId, schema);
      return schema;
    });
  }

  /** A cell's answer under `epoch`; with no epoch, it is computed and not stored. */
  async cell(
    cell: ProvenanceCell,
    epoch: string | null,
    load: () => Promise<CellResult>,
  ): Promise<CellResult> {
    if (!epoch) return load();
    const stored = await this.remember(
      cellCacheKey(cell, epoch),
      cellTtlMs,
      () => load().then((r) => ({ ...r, key: '' })),
    );
    return { ...stored, key: cell.key };
  }

  /** Field Lineage under `epoch`; with no epoch, computed and not stored. */
  async fieldLineage<T>(
    resourceWriterId: string,
    epoch: string | null,
    sourcePrefix: string | null,
    load: () => Promise<T>,
  ): Promise<T> {
    if (!epoch) return load();
    return this.remember(
      fieldLineageCacheKey(resourceWriterId, epoch, sourcePrefix),
      () => LINEAGE_CACHE_TTL_MS.fieldLineage,
      load,
    );
  }

  private remember<T>(
    key: string,
    ttlOf: (value: T) => number,
    load: () => Promise<T>,
  ): Promise<T> {
    return this.coalesce(key, async () => {
      try {
        const hit = await this.redisCall(() => this.redis.get<T>(key));
        if (hit !== undefined && hit !== null) {
          this.metrics?.recordCacheAccess('lineage-redis', 'hit');
          return hit;
        }
        this.metrics?.recordCacheAccess('lineage-redis', 'miss');
      } catch (error) {
        this.metrics?.recordCacheAccess('lineage-redis', 'get-error');
        this.logger.warn(`lineage cache get failed: ${String(error)}`);
      }
      const value = await load();
      try {
        await this.redisCall(() => this.redis.set(key, value, ttlOf(value)));
      } catch (error) {
        this.logger.warn(`lineage cache set failed: ${String(error)}`);
      }
      return value;
    });
  }

  private redisCall<T>(call: () => Promise<T>): Promise<T> {
    return within(
      LINEAGE_REDIS_TIMEOUT_MS,
      call(),
      () => new RedisTimeout(`no answer in ${LINEAGE_REDIS_TIMEOUT_MS} ms`),
    );
  }

  /**
   * Identical work in flight in this process runs once; every caller gets its outcome. Past the
   * deadline every caller gets Lineage Unavailable and the entry is dropped, so the next caller
   * runs the work again.
   */
  private coalesce<T>(key: string, run: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key);
    if (existing) {
      this.metrics?.recordCacheAccess('lineage-redis', 'coalesced');
      return existing as Promise<T>;
    }
    const promise: Promise<T> = within(
      this.deadlineMs,
      run(),
      () =>
        new LineageUnavailableError(
          `lineage work did not finish within ${this.deadlineMs} ms`,
        ),
    ).finally(() => {
      if (this.inflight.get(key) === promise) this.inflight.delete(key);
    });
    this.inflight.set(key, promise);
    return promise;
  }
}
