import { MetricsService } from '../../metrics/metrics.service';
import { resolveHybridIndex } from '../../search/internal/hybrid-index';
import { noteDegraded, runTrackingDegraded } from './degraded-scope';

describe('degraded scope', () => {
  it('is not degraded when nothing was noted', async () => {
    await expect(runTrackingDegraded(async () => 1)).resolves.toEqual({
      result: 1,
      degraded: false,
    });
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
