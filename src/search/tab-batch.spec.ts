import {
  noteDegraded,
  readBesideList,
  runTrackingDegraded,
} from 'src/common/degraded/degraded-scope';
import { splitByCanShare, SharedRead } from './tab-batch';

const term = (v: string) => ({ term: { f: v } });

describe('SharedRead', () => {
  it('runs once when every party has joined or left, and answers each one', async () => {
    const run = jest.fn(
      async (requests: ReadonlyMap<number, string>) =>
        new Map([...requests].map(([p, r]) => [p, `${r}!`])),
    );
    const meet = new SharedRead(3, run);
    const first = meet.join(0, 'a');
    meet.skip(1);
    expect(run).not.toHaveBeenCalled();
    const third = meet.join(2, 'c');
    await expect(Promise.all([first, third])).resolves.toEqual(['a!', 'c!']);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('a loss of the shared run counts for the whole search, also when a tab starts it', async () => {
    const { listComplete } = await runTrackingDegraded(async () => {
      const meet = new SharedRead<string, string>(2, async () => {
        noteDegraded();
        return new Map([[0, 'main']]);
      });
      const main = meet.join(0, 'a');
      await readBesideList('need_tabs', async () => meet.skip(1));
      await main;
    });
    expect(listComplete).toBe(false);
  });

  it('gives a party one turn only, and a failed run rejects every party', async () => {
    const meet = new SharedRead(2, async () => {
      throw new Error('es down');
    });
    const first = meet.join(0, 'a');
    expect(meet.join(0, 'again')).toBeUndefined();
    const second = meet.join(1, 'b');
    await expect(first).rejects.toThrow('es down');
    await expect(second).rejects.toThrow('es down');
  });
});

describe('splitByCanShare', () => {
  it('folds the searches that only add filters to the base one', () => {
    const {
      base,
      shared: folded,
      unshared: alone,
    } = splitByCanShare(
      new Map([
        [1, { index: 'a', filters: [term('x'), term('food')] }],
        [0, { index: 'a', filters: [term('x')] }],
        [2, { index: 'a', filters: [term('y')] }],
        [3, { index: 'b', filters: [term('x')] }],
      ]),
      (r) => r.filters,
      (r) => r.index,
    );
    expect(base.filters).toEqual([term('x')]);
    expect([...folded]).toEqual([
      [1, [term('food')]],
      [0, []],
    ]);
    expect(alone).toEqual([2, 3]);
  });
});
