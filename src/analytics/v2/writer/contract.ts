export type RawEvent = Record<string, unknown>;

/** An event the writer can store: an object with a known `event` (and `servedFrom` on a search). */
export interface Event extends RawEvent {
  event: 'search' | 'resource_fetch';
}

export class InvalidEvent extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

/**
 * Picks the table the event goes to; the contract itself is not checked here. Norse-API checks
 * every event against the contract before it reaches the queue, and the database's types,
 * NOT NULL and CHECK constraints refuse what still breaks it: such an event goes to the
 * dead-letter queue. Unknown fields are ignored, so a producer with a newer contract than the
 * writer does not lose events.
 */
export function parseEvent(raw: unknown): Event {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new InvalidEvent('event is not an object');
  }
  const event = raw as RawEvent;
  if (event.event === 'resource_fetch') return event as Event;
  if (event.event !== 'search') {
    throw new InvalidEvent(`unknown event: ${short(event.event)}`);
  }
  if (event.servedFrom !== 'norse_api' && event.servedFrom !== 'norse_cache') {
    throw new InvalidEvent(`unknown servedFrom: ${short(event.servedFrom)}`);
  }
  return event as Event;
}

/** A client's value as kept in a dead letter and a log: a short string, else only its type. */
function short(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value.slice(0, 50));
  if (value === undefined || value === null) return 'missing';
  return Array.isArray(value) ? 'array' : typeof value;
}
