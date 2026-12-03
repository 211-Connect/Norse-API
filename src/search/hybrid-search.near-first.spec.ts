import { nearbyOf } from './hybrid-search.service';

const MILE = 1609.344;
const miles = (...m: [string, number][]) =>
  new Map(m.map(([id, v]) => [id, v * MILE]));

describe('nearbyOf', () => {
  it('says some when one kept id is under the edge', () => {
    expect(nearbyOf(['a', 'b'], miles(['a', 30], ['b', 24.9]), 25)).toBe(
      'some',
    );
  });

  it('says none when every located kept id is at or past the edge', () => {
    expect(nearbyOf(['a', 'b'], miles(['a', 30], ['b', 25]), 25)).toBe('none');
  });

  it('does not count an id outside the kept set', () => {
    expect(nearbyOf(['a'], miles(['a', 30], ['z', 1]), 25)).toBe('none');
  });

  it('says none for ids with no distance read', () => {
    expect(nearbyOf(['a', 'b'], new Map(), 25)).toBe('none');
  });

  it('says none for an empty kept set', () => {
    expect(nearbyOf([], miles(['a', 1]), 25)).toBe('none');
  });
});
