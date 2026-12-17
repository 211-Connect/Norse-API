import { InvalidEvent, parseEvent } from '../contract';

const reason = (raw: unknown) => {
  try {
    parseEvent(raw);
    return null;
  } catch (error) {
    return (error as InvalidEvent).reason;
  }
};

describe('writer parseEvent', () => {
  it('takes searches from the API or the cache and resource fetches', () => {
    expect(reason({ event: 'search', servedFrom: 'norse_api' })).toBeNull();
    expect(reason({ event: 'search', servedFrom: 'norse_cache' })).toBeNull();
    expect(reason({ event: 'resource_fetch' })).toBeNull();
  });

  it('refuses what it cannot put in a table', () => {
    expect(reason('text')).toBe('event is not an object');
    expect(reason([])).toBe('event is not an object');
    expect(reason(null)).toBe('event is not an object');
    expect(reason({ event: 'click' })).toBe('unknown event: "click"');
    expect(reason({})).toBe('unknown event: missing');
    expect(reason({ event: 'search', servedFrom: 1 })).toBe(
      'unknown servedFrom: number',
    );
  });

  it('keeps an unknown value short', () => {
    expect(reason({ event: 'x'.repeat(500) })).toBe(
      `unknown event: "${'x'.repeat(50)}"`,
    );
  });

  it('does not check the contract: unknown fields pass', () => {
    expect(reason({ event: 'resource_fetch', newField: 1 })).toBeNull();
  });
});
