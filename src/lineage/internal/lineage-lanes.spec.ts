import {
  LaneLimits,
  LineageLanes,
  LineageSaturatedError,
} from './lineage-lanes';

const limits = (over: Partial<LaneLimits> = {}): LaneLimits => ({
  requests: { interactive: 2, bulk: 1 },
  slots: 1,
  queue: { interactive: 5, bulk: 5 },
  maxWaitMs: 1_000,
  retryAfterSeconds: 7,
  ...over,
});

/** A task that runs until released, recording when it started. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { open, opened };
}

describe('LineageLanes', () => {
  describe('admit', () => {
    it('refuses a request at once when its lane already runs its limit, and leaves the other lane open', async () => {
      const lanes = new LineageLanes(limits());
      const g = gate();
      const first = lanes.admit('bulk', () => g.opened);
      await expect(lanes.admit('bulk', async () => 'x')).rejects.toEqual(
        expect.objectContaining({ lane: 'bulk', retryAfterSeconds: 7 }),
      );
      await expect(lanes.admit('interactive', async () => 'ran')).resolves.toBe(
        'ran',
      );
      expect(lanes.running()).toEqual({ interactive: 0, bulk: 1 });
      g.open();
      await first;
      await expect(lanes.admit('bulk', async () => 'next')).resolves.toBe(
        'next',
      );
    });

    it('frees the request when it fails', async () => {
      const lanes = new LineageLanes(limits());
      await expect(
        lanes.admit('bulk', async () => {
          throw new Error('snowflake said no');
        }),
      ).rejects.toThrow('snowflake said no');
      expect(lanes.running()).toEqual({ interactive: 0, bulk: 0 });
    });
  });

  it('runs at most `slots` queries at once', async () => {
    const lanes = new LineageLanes(limits({ slots: 2 }));
    const g = gate();
    let running = 0;
    let peak = 0;
    const task = () =>
      lanes.run('bulk', async () => {
        running++;
        peak = Math.max(peak, running);
        await g.opened;
        running--;
      });
    const all = Promise.all([task(), task(), task(), task()]);
    await new Promise((r) => setImmediate(r));
    expect(lanes.snapshot()).toEqual({ active: 2, interactive: 0, bulk: 2 });
    g.open();
    await all;
    expect(peak).toBe(2);
    expect(lanes.snapshot()).toEqual({ active: 0, interactive: 0, bulk: 0 });
  });

  it('gives a freed slot to interactive before bulk, even when bulk queued first', async () => {
    const lanes = new LineageLanes(limits());
    const g = gate();
    const order: string[] = [];
    const first = lanes.run('bulk', () => g.opened);
    const bulk = lanes.run('bulk', async () => void order.push('bulk'));
    const interactive = lanes.run(
      'interactive',
      async () => void order.push('interactive'),
    );
    g.open();
    await Promise.all([first, bulk, interactive]);
    expect(order).toEqual(['interactive', 'bulk']);
  });

  it('refuses a query whose lane queue is full, and leaves the other lane open', async () => {
    const lanes = new LineageLanes(
      limits({ queue: { interactive: 1, bulk: 1 } }),
    );
    const g = gate();
    const held = lanes.run('bulk', () => g.opened);
    const queued = lanes.run('bulk', async () => 'ran');
    await expect(lanes.run('bulk', async () => 'x')).rejects.toEqual(
      expect.objectContaining({ lane: 'bulk', retryAfterSeconds: 7 }),
    );
    const interactive = lanes.run('interactive', async () => 'ran');
    g.open();
    await expect(Promise.all([held, queued, interactive])).resolves.toEqual([
      undefined,
      'ran',
      'ran',
    ]);
  });

  it('refuses a query that waits longer than maxWaitMs, and forgets it', async () => {
    jest.useFakeTimers();
    try {
      const lanes = new LineageLanes(limits({ maxWaitMs: 50 }));
      const g = gate();
      const held = lanes.run('bulk', () => g.opened);
      const waiting = lanes.run('bulk', async () => 'late');
      jest.advanceTimersByTime(51);
      await expect(waiting).rejects.toBeInstanceOf(LineageSaturatedError);
      expect(lanes.snapshot()).toEqual({ active: 1, interactive: 0, bulk: 0 });
      g.open();
      await held;
      expect(lanes.snapshot().active).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('frees the slot when a query fails', async () => {
    const lanes = new LineageLanes(limits());
    await expect(
      lanes.run('bulk', async () => {
        throw new Error('snowflake said no');
      }),
    ).rejects.toThrow('snowflake said no');
    await expect(lanes.run('bulk', async () => 'next')).resolves.toBe('next');
    expect(lanes.snapshot().active).toBe(0);
  });
});
