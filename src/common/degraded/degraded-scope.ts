import { AsyncLocalStorage } from 'node:async_hooks';

/** The reads that cannot change which services a list holds or their order. */
export type ReadBesideList =
  | 'filter_counts'
  | 'need_counts'
  | 'label_check'
  | 'more_crisis_lines'
  | 'map_pins'
  | 'need_tabs'
  | 'questions';

type Lost = Set<'list' | ReadBesideList>;

const scope = new AsyncLocalStorage<Lost>();

export function noteDegraded(): void {
  scope.getStore()?.add('list');
}

/**
 * The list of this request was decided before, so a loss noted so far changes
 * its questions only.
 */
export function listAlreadyDecided(): void {
  const lost = scope.getStore();
  if (lost?.delete('list')) lost.add('questions');
}

/** Says whether `run` lost a read, and still counts the loss around it. */
export async function runReportingLoss<T>(
  run: () => Promise<T>,
): Promise<{ result: T; degraded: boolean; listComplete: boolean }> {
  const outer = scope.getStore();
  const lost: Lost = new Set();
  try {
    const result = await scope.run(lost, run);
    return { result, degraded: lost.size > 0, listComplete: !lost.has('list') };
  } finally {
    for (const read of lost) outer?.add(read);
  }
}

/** A loss inside `run` counts as this read only, not as the list. */
export async function readBesideList<T>(
  read: ReadBesideList,
  run: () => Promise<T>,
): Promise<T> {
  const outer = scope.getStore();
  const lost: Lost = new Set();
  try {
    return await scope.run(lost, run);
  } finally {
    if (lost.size > 0) outer?.add(read);
  }
}

export async function runTrackingDegraded<T>(
  run: () => Promise<T>,
): Promise<{ result: T; degraded: boolean; listComplete: boolean }> {
  const lost: Lost = new Set();
  const result = await scope.run(lost, run);
  return { result, degraded: lost.size > 0, listComplete: !lost.has('list') };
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
