import { MetricsService } from '../../metrics/metrics.service';
import { resolveHybridIndex } from '../../search/internal/hybrid-index';
import {
  getOrSetComplete,
  noteDegraded,
  readBesideList,
  runTrackingDegraded,
} from './degraded-scope';

describe('degraded scope', () => {
  it('is not degraded when nothing was noted', async () => {
    await expect(runTrackingDegraded(async () => 1)).resolves.toEqual({
      result: 1,
      degraded: false,
      listComplete: true,
    });
  });

  it.each([
    ['a note', async () => noteDegraded(), true, false],
    [
      'a note in a read beside the list',
      () => readBesideList('map_pins', async () => noteDegraded()),
      true,
      true,
    ],
    [
      'a read beside the list that rejects after a note',
      () =>
        readBesideList('filter_counts', async () => {
          noteDegraded();
          throw new Error('boom');
        }).catch(() => undefined),
      true,
      true,
    ],
    [
      'a complete read beside the list',
      () => readBesideList('more_crisis_lines', async () => 1),
      false,
      true,
    ],
    [
      'a degraded cached value',
      () =>
        getOrSetComplete(
          (compute) => compute(),
          async () => noteDegraded(),
        ),
      true,
      false,
    ],
  ])('%s', async (_name, run, degraded, listComplete) => {
    await expect(runTrackingDegraded<unknown>(run)).resolves.toMatchObject({
      degraded,
      listComplete,
    });
  });

  it('runs a read beside the list outside a scope', async () => {
    await expect(readBesideList('map_pins', async () => 1)).resolves.toBe(1);
  });

  it('sees a note from a promise started inside the scope', async () => {
    const run = await runTrackingDegraded(async () => {
      await Promise.resolve().then(() => noteDegraded());
      return 1;
    });
    expect(run.degraded).toBe(true);
  });

  it('keeps parallel requests apart', async () => {
    const [bad, good] = await Promise.all([
      runTrackingDegraded(async () => {
        await Promise.resolve();
        noteDegraded();
      }),
      runTrackingDegraded(async () => {
        await Promise.resolve();
      }),
    ]);
    expect([bad.degraded, good.degraded]).toEqual([true, false]);
  });

  it('does nothing outside a scope', () => {
    expect(() => noteDegraded()).not.toThrow();
  });

  const metrics = new MetricsService();
  const observe = (dependency: string, fn: () => Promise<unknown>) =>
    runTrackingDegraded(() =>
      metrics.observeDownstream(dependency, 'op', fn).catch(() => undefined),
    ).then((r) => r.degraded);

  it.each([
    ['a thrown Elasticsearch call', () => Promise.reject(new Error('boom'))],
    ['an Elasticsearch timeout', async () => ({ timed_out: true })],
    ['a failed shard', async () => ({ _shards: { failed: 1 } })],
  ])('marks %s', async (_name, fn) => {
    await expect(observe('elasticsearch', fn)).resolves.toBe(true);
  });

  it('does not mark a complete Elasticsearch answer', async () => {
    await expect(
      observe('elasticsearch', async () => ({
        timed_out: false,
        _shards: { failed: 0 },
      })),
    ).resolves.toBe(false);
    await expect(observe('elasticsearch', async () => true)).resolves.toBe(
      false,
    );
  });

  it('does not mark one failed side of the embedding race', async () => {
    await expect(
      observe('embed', () => Promise.reject(new Error('boom'))),
    ).resolves.toBe(false);
  });

  it('marks a failed hybrid alias check', async () => {
    const run = await runTrackingDegraded(() =>
      resolveHybridIndex(
        {
          elasticsearch: {} as never,
          cache: { getOrSet: () => Promise.reject(new Error('coalesced')) },
          metrics,
          logger: { warn: () => undefined },
        },
        't',
        'en',
      ),
    );
    expect(run.degraded).toBe(true);
  });
});
