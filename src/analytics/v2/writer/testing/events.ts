import { randomBytes, randomUUID } from 'node:crypto';
import { fixture } from '../../../contract/testing/contract-fixtures';

export function uuid7(): string {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(Date.now(), 0, 6);
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A cache-hit search as Norse sends it after ISS-3068: the source search's fields, its own ids. */
export function cacheHit(
  source: Record<string, unknown>,
  eventId = uuid7(),
): Record<string, unknown> {
  const event = structuredClone(source);
  delete event.requestId;
  delete event.latencyMs;
  delete event.cacheHits;
  return {
    ...event,
    eventId,
    searchId: eventId,
    servedFrom: 'norse_cache',
    resultsFromSearchId: source.searchId,
    surface: 'website',
  };
}

/**
 * A v2 search with needs, a v1 search, a cache hit of the v1 search and a resource fetch from
 * the v2 search, all for one new tenant.
 */
export function sampleBatch(tenant = randomUUID()) {
  const v2 = fixture('search.website-v2');
  const v1 = fixture('search.website-v1');
  const resourceFetch = fixture('resource_fetch.website');
  for (const event of [v2, v1, resourceFetch]) {
    event.tenantId = tenant;
    event.eventId = uuid7();
    event.requestId = event.eventId;
  }
  for (const search of [v2, v1]) {
    search.searchId = search.eventId;
    search.parentRequestId = null;
    search.refinementType = null;
  }
  resourceFetch.searchId = v2.searchId;
  const events = [v2, v1, cacheHit(v1), resourceFetch];
  return { tenant, events, needCount: (v2.needs as unknown[]).length };
}
