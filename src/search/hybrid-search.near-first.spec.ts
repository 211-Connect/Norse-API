import { nearFirst } from './hybrid-search.service';

const MILE = 1609.344;
const EDGES = [10, 25];
const miles = (...m: [string, number][]) =>
  new Map(m.map(([id, v]) => [id, v * MILE]));

describe('nearFirst', () => {
  it('orders the shortlist by band and keeps topic order inside a band', () => {
    const meters = miles(['a', 30], ['b', 5], ['c', 12], ['d', 2], ['e', 20]);
    const out = nearFirst(['a', 'b', 'c', 'd', 'e'], meters, 5, EDGES);
    expect(out.ids).toEqual(['b', 'd', 'c', 'e', 'a']);
  });

  it('puts ids with no map point in the first band', () => {
    const meters = miles(['a', 30], ['c', 12]);
    const out = nearFirst(['a', 'b', 'c', 'd'], meters, 4, EDGES);
    expect(out.ids).toEqual(['b', 'd', 'c', 'a']);
  });

  it('leaves ids after the shortlist unchanged', () => {
    const meters = miles(['a', 30], ['b', 2], ['c', 1], ['d', 1]);
    const out = nearFirst(['a', 'b', 'c', 'd'], meters, 2, EDGES);
    expect(out.ids).toEqual(['b', 'a', 'c', 'd']);
  });

  it('handles a shortlist larger than the list', () => {
    const meters = miles(['a', 30], ['b', 2]);
    const out = nearFirst(['a', 'b'], meters, 10, EDGES);
    expect(out.ids).toEqual(['b', 'a']);
  });

  it('treats a distance on an edge as the next band', () => {
    const meters = miles(['a', 10], ['b', 9.9]);
    const out = nearFirst(['a', 'b'], meters, 2, EDGES);
    expect(out.ids).toEqual(['b', 'a']);
  });

  it('says none when every located shortlist id is past the last edge', () => {
    const meters = miles(['a', 30], ['b', 40], ['c', 1]);
    const out = nearFirst(['a', 'b', 'c'], meters, 2, EDGES);
    expect(out.nearby).toBe('none');
    expect(out.ids).toEqual(['a', 'b', 'c']);
  });

  it('says none when the shortlist has only ids with no map point', () => {
    const out = nearFirst(['a', 'b'], new Map(), 2, EDGES);
    expect(out.nearby).toBe('none');
    expect(out.ids).toEqual(['a', 'b']);
  });

  it('says some when one located shortlist id is under the last edge', () => {
    const meters = miles(['a', 30], ['b', 24.9]);
    const out = nearFirst(['a', 'b'], meters, 2, EDGES);
    expect(out.nearby).toBe('some');
  });

  it('does not count a near id after the shortlist', () => {
    const meters = miles(['a', 30], ['b', 1]);
    const out = nearFirst(['a', 'b'], meters, 1, EDGES);
    expect(out.nearby).toBe('none');
    expect(out.ids).toEqual(['a', 'b']);
  });
});
