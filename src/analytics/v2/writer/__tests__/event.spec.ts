import { routeEvent, UnknownEvent } from '../event';

/** Why routeEvent refuses `raw`, or null when it takes it. */
function refusalOf(raw: unknown): string | null {
  try {
    routeEvent(raw);
    return null;
  } catch (error) {
    if (!(error instanceof UnknownEvent)) throw error;
    return error.reason;
  }
}

describe('routeEvent', () => {
  it('takes searches from the API or the cache and resource fetches', () => {
    expect(refusalOf({ event: 'search', servedFrom: 'norse_api' })).toBeNull();
    expect(
      refusalOf({ event: 'search', servedFrom: 'norse_cache' }),
    ).toBeNull();
    expect(refusalOf({ event: 'resource_fetch' })).toBeNull();
  });

  it('refuses what it has no table for', () => {
    expect(refusalOf('text')).toBe('event is not an object');
    expect(refusalOf([])).toBe('event is not an object');
    expect(refusalOf(null)).toBe('event is not an object');
    expect(refusalOf({ event: 'click' })).toBe('unknown event: "click"');
    expect(refusalOf({})).toBe('unknown event: missing');
    expect(refusalOf({ event: 'search', servedFrom: 1 })).toBe(
      'unknown servedFrom: number',
    );
  });

  it('keeps an unknown value short', () => {
    expect(refusalOf({ event: 'x'.repeat(500) })).toBe(
      `unknown event: "${'x'.repeat(50)}"`,
    );
  });

  it('does not check the contract: unknown fields pass', () => {
    expect(refusalOf({ event: 'resource_fetch', newField: 1 })).toBeNull();
  });
});
