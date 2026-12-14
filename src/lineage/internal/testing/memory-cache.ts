/**
 * An in-memory stand-in for the app Redis cache-manager (get/set with a TTL), for lineage tests.
 * Test-only: excluded from the build. `fail` makes every call throw, like Redis being down.
 */
export class MemoryCache {
  readonly store = new Map<string, { value: unknown; ttl: number }>();
  fail = false;

  async get<T>(key: string): Promise<T | undefined> {
    if (this.fail) throw new Error('redis down');
    return this.store.get(key)?.value as T | undefined;
  }

  async set<T>(key: string, value: T, ttl: number): Promise<T> {
    if (this.fail) throw new Error('redis down');
    this.store.set(key, { value: structuredClone(value), ttl });
    return value;
  }
}
