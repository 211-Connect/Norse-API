import { DocumentFacts, DocumentFactsReads } from './document-facts-reads';

const factsOf = (id: string): DocumentFacts => ({ docId: id, key: id });
const rowsOf = (count: number, prefix = 'd') =>
  Array.from({ length: count }, (_, i) => ({
    id: `${prefix}${i}`,
    cacheKey: `key-${prefix}${i}`,
  }));

const build = (
  opts: {
    cached?: string[];
    missing?: string[];
    fails?: (ids: string[]) => boolean;
  } = {},
) => {
  const calls: string[][] = [];
  const kept: string[] = [];
  let running = 0;
  let most = 0;
  const reads = new DocumentFactsReads({
    stored: async (keys) =>
      keys.map((key) =>
        opts.cached?.includes(key) ? factsOf(key.slice(4)) : undefined,
      ),
    open: async (ids) => {
      calls.push(ids);
      most = Math.max(most, ++running);
      await new Promise((r) => setImmediate(r));
      running--;
      if (opts.fails?.(ids)) throw new Error('timed out');
      return new Map(
        ids
          .filter((id) => !opts.missing?.includes(id))
          .map((id) => [id, factsOf(id)]),
      );
    },
    keep: (entries) => kept.push(...Object.keys(entries)),
  });
  return { reads, calls, kept, most: () => most };
};

describe('DocumentFactsReads', () => {
  it('opens each document once for callers with the same rows', async () => {
    const { reads, calls, kept, most } = build();
    const rows = rowsOf(1000);
    const answers = await Promise.all([1, 2, 3, 4].map(() => reads.of(rows)));
    for (const answer of answers) {
      expect(answer).toEqual(rows.map(({ id }) => factsOf(id)));
    }
    expect(new Set(calls.flat()).size).toBe(1000);
    expect(calls.map((ids) => ids.length)).toEqual([250, 250, 250, 250]);
    expect(most()).toBe(4);
    expect(kept).toHaveLength(1000);
  });

  it('runs at most 4 reads at a time over all callers', async () => {
    const { reads, calls, most } = build();
    await Promise.all([
      reads.of(rowsOf(1000, 'a')),
      reads.of(rowsOf(1000, 'b')),
    ]);
    expect(calls).toHaveLength(8);
    expect(most()).toBe(4);
  });

  it('fails only the callers of a failed part, and reads it again', async () => {
    let down = true;
    const { reads, calls } = build({
      fails: (ids) => down && ids.includes('d0'),
    });
    const rows = rowsOf(500);
    const [first, both, second] = await Promise.allSettled([
      reads.of(rows.slice(0, 250)),
      reads.of(rows),
      reads.of(rows.slice(250)),
    ]);
    expect([first.status, both.status, second.status]).toEqual([
      'rejected',
      'rejected',
      'fulfilled',
    ]);
    expect(calls).toHaveLength(2);

    down = false;
    await expect(reads.of(rows)).resolves.toHaveLength(500);
    expect(calls.map((ids) => ids.length)).toEqual([250, 250, 250]);
  });

  it('does not open a stored document', async () => {
    const { reads, calls, kept } = build({ cached: ['key-d0'] });
    await expect(reads.of(rowsOf(2))).resolves.toEqual([
      factsOf('d0'),
      factsOf('d1'),
    ]);
    expect(calls).toEqual([['d1']]);
    expect(kept).toEqual(['key-d1']);
  });

  it('gives undefined for a missing document and stores nothing for it', async () => {
    const { reads, kept } = build({ missing: ['d1'] });
    await expect(reads.of(rowsOf(2))).resolves.toEqual([
      factsOf('d0'),
      undefined,
    ]);
    expect(kept).toEqual(['key-d0']);
  });
});
