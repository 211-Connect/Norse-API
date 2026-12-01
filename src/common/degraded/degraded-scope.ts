import { AsyncLocalStorage } from 'node:async_hooks';

const scope = new AsyncLocalStorage<{ degraded: boolean }>();

/**
 * Call where a failure is swallowed and the answer goes on with less. Outside
 * `runTrackingDegraded` it does nothing.
 */
export function noteDegraded(): void {
  const state = scope.getStore();
  if (state) state.degraded = true;
}

/** Runs `run` and reports whether anything under it called `noteDegraded`. */
export async function runTrackingDegraded<T>(
  run: () => Promise<T>,
): Promise<{ result: T; degraded: boolean }> {
  const state = { degraded: false };
  const result = await scope.run(state, run);
  return { result, degraded: state.degraded };
}

class DegradedValue<T> extends Error {
  constructor(readonly value: T) {
    super('degraded value, not cached');
  }
}

/**
 * For a get-or-set cache: a value computed with a degradation is thrown through
 * the cache, so it is not stored, and every caller that shares the computation
 * gets the value and the note.
 */
export async function getOrSetComplete<T>(
  getOrSet: (compute: () => Promise<T>) => Promise<T>,
  compute: () => Promise<T>,
): Promise<T> {
  try {
    return await getOrSet(async () => {
      const { result, degraded } = await runTrackingDegraded(compute);
      if (degraded) throw new DegradedValue(result);
      return result;
    });
  } catch (error) {
    if (!(error instanceof DegradedValue)) throw error;
    noteDegraded();
    return (error as DegradedValue<T>).value;
  }
}

/** An Elasticsearch 200 that holds only a part of the answer. */
export function isPartialElasticsearchResult(result: unknown): boolean {
  const body = result as {
    timed_out?: unknown;
    _shards?: { failed?: number };
  } | null;
  return body?.timed_out === true || (body?._shards?.failed ?? 0) > 0;
}
