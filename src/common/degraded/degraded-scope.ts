import { AsyncLocalStorage } from 'node:async_hooks';

const scope = new AsyncLocalStorage<{ degraded: boolean }>();

export function noteDegraded(): void {
  const state = scope.getStore();
  if (state) state.degraded = true;
}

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

export function isPartialElasticsearchResult(result: unknown): boolean {
  const body = result as {
    timed_out?: unknown;
    _shards?: { failed?: number };
  } | null;
  return body?.timed_out === true || (body?._shards?.failed ?? 0) > 0;
}
