import {
  cellCacheKey,
  cellTtlMs,
  LINEAGE_CACHE_TTL_MS,
  LineageCache,
} from './lineage-cache';
import { refusal } from './lineage.types';
import type {
  CellResult,
  ProvenanceCell,
  RefusalReason,
} from './lineage.types';
import { MemoryCache } from './testing/memory-cache';

const cell = (over: Partial<ProvenanceCell> = {}): ProvenanceCell => ({
  key: 'k1',
  resourceWriterId: 'e5c1130a-7266-4a41-8875-f00fa8edeb74',
  entityType: 'location',
  record: { space: 'staging', id: 'r1' },
  field: 'NAME',
  shownValue: 'Main St Clinic',
  ...over,
});

const eligible = (key = 'k1'): CellResult => ({
  key,
  epoch: 'run-1',
  contributor: null,
  explanation: null,
  eligibility: {
    eligible: true,
    target: { table: 'T', recordId: 'r1', column: 'NAME' },
  },
});

const refused = (reason: RefusalReason): CellResult => ({
  ...eligible(),
  eligibility: { eligible: false, refusal: refusal(reason, 'd') },
});

describe('cellCacheKey', () => {
  it("moves with the epoch and the shown value, and ignores the caller's key", () => {
    const base = cellCacheKey(cell(), 'run-1');
    expect(cellCacheKey(cell({ key: 'other' }), 'run-1')).toBe(base);
    expect(cellCacheKey(cell(), 'run-2')).not.toBe(base);
    expect(cellCacheKey(cell({ shownValue: 'Other' }), 'run-1')).not.toBe(base);
    expect(cellCacheKey(cell({ shownValue: null }), 'run-1')).not.toBe(
      cellCacheKey(cell({ shownValue: 'null' }), 'run-1'),
    );
    expect(cellCacheKey(cell({ path: 'A.B' }), 'run-1')).not.toBe(base);
  });
});

describe('cellTtlMs', () => {
  it('keeps final answers long, and refusals that can change without a new epoch short', () => {
    expect(cellTtlMs(eligible())).toBe(LINEAGE_CACHE_TTL_MS.cell);
    expect(cellTtlMs(refused('transformed_field'))).toBe(
      LINEAGE_CACHE_TTL_MS.cell,
    );
    for (const reason of [
      'lineage_run_mismatch',
      'stale_row_lineage',
      'record_not_found',
      'no_row_lineage',
      'source_row_missing',
      'id_not_translated',
    ] as RefusalReason[]) {
      expect(cellTtlMs(refused(reason))).toBe(
        LINEAGE_CACHE_TTL_MS.cellSettling,
      );
    }
  });
});

describe('LineageCache', () => {
  it("answers a repeated cell from Redis with the caller's own key", async () => {
    const redis = new MemoryCache();
    const cache = new LineageCache(redis as any);
    const load = jest.fn(async () => eligible());
    await cache.cell(cell(), 'run-1', load);
    const again = await cache.cell(cell({ key: 'k2' }), 'run-1', load);
    expect(load).toHaveBeenCalledTimes(1);
    expect(again.key).toBe('k2');
    const [stored] = [...redis.store.values()];
    expect(stored.ttl).toBe(LINEAGE_CACHE_TTL_MS.cell);
  });

  it('asks again under a new epoch, and does not store without one', async () => {
    const redis = new MemoryCache();
    const cache = new LineageCache(redis as any);
    const load = jest.fn(async () => eligible());
    await cache.cell(cell(), 'run-1', load);
    await cache.cell(cell(), 'run-2', load);
    await cache.cell(cell(), null, load);
    await cache.cell(cell(), null, load);
    expect(load).toHaveBeenCalledTimes(4);
    expect(redis.store.size).toBe(2);
  });

  it('never stores a failure', async () => {
    const redis = new MemoryCache();
    const cache = new LineageCache(redis as any);
    await expect(
      cache.cell(cell(), 'run-1', async () => {
        throw new Error('unavailable');
      }),
    ).rejects.toThrow('unavailable');
    expect(redis.store.size).toBe(0);
  });

  it('answers when Redis is down, without storing', async () => {
    const redis = new MemoryCache();
    redis.fail = true;
    const cache = new LineageCache(redis as any);
    const load = jest.fn(async () => eligible());
    await expect(cache.cell(cell(), 'run-1', load)).resolves.toMatchObject({
      key: 'k1',
    });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('runs identical in-flight work once', async () => {
    const cache = new LineageCache(new MemoryCache() as any);
    let release!: () => void;
    const load = jest.fn(
      () => new Promise<CellResult>((r) => (release = () => r(eligible()))),
    );
    const a = cache.cell(cell({ key: 'a' }), 'run-1', load);
    const b = cache.cell(cell({ key: 'b' }), 'run-1', load);
    await new Promise((r) => setImmediate(r));
    release();
    const [ra, rb] = await Promise.all([a, b]);
    expect(load).toHaveBeenCalledTimes(1);
    expect([ra.key, rb.key]).toEqual(['a', 'b']);
  });

  it('reads an epoch once per minute, a null epoch included', async () => {
    const cache = new LineageCache(new MemoryCache() as any);
    const load = jest.fn(async () => null);
    expect(await cache.epoch('DUPAGEC211', load)).toBeNull();
    expect(await cache.epoch('DUPAGEC211', load)).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('remembers a known writer schema, not an unknown writer', async () => {
    const cache = new LineageCache(new MemoryCache() as any);
    const known = jest.fn(async () => 'DUPAGEC211');
    const unknown = jest.fn(async () => null);
    await cache.writerSchema('w1', known);
    await cache.writerSchema('w1', known);
    await cache.writerSchema('w2', unknown);
    await cache.writerSchema('w2', unknown);
    expect(known).toHaveBeenCalledTimes(1);
    expect(unknown).toHaveBeenCalledTimes(2);
  });
});
