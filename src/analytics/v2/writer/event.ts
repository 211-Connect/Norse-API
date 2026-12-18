/** An event the writer can store: an object with a known `event` (and `servedFrom` on a search). */
export interface Event extends Record<string, unknown> {
  event: 'search' | 'resource_fetch';
}

export class UnknownEvent extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

/**
 * Checks that the writer knows where the event goes: `event`, and `servedFrom` on a search.
 * It does not check the contract: Norse-API queues only events that pass it, and the database's
 * types, NOT NULL and CHECK constraints refuse what still breaks it. Unknown fields are ignored,
 * so a producer with a newer contract than the writer does not lose events.
 */
export function routeEvent(raw: unknown): Event {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new UnknownEvent('event is not an object');
  }
  const event = raw as Record<string, unknown>;
  if (event.event === 'resource_fetch') return event as Event;
  if (event.event !== 'search') {
    throw new UnknownEvent(`unknown event: ${short(event.event)}`);
  }
  if (event.servedFrom !== 'norse_api' && event.servedFrom !== 'norse_cache') {
    throw new UnknownEvent(`unknown servedFrom: ${short(event.servedFrom)}`);
  }
  return event as Event;
}

/** A client's value as kept in a log and a rejected event: a short string, else its type. */
function short(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value.slice(0, 50));
  if (value === undefined || value === null) return 'missing';
  return Array.isArray(value) ? 'array' : typeof value;
}
