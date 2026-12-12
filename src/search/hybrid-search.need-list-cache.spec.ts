import {
  needListCacheKey,
  packNeedList,
  unpackNeedList,
} from './hybrid-search.service';

const list = () => ({
  ids: ['a', 'b'],
  top: 3.5,
  scores: new Map([
    ['a', 3.5],
    ['b', 2],
  ]),
  complete: true,
  floor: 2,
  partial: false,
  itemWeights: new Map([
    ['a', 1],
    ['b', 0.9],
  ]),
  keys: new Map([
    ['a', 'k1'],
    ['b', 'k2'],
  ]),
});

describe('need list cache', () => {
  it('a stored list reads back equal after a JSON round trip', () => {
    const stored = JSON.parse(JSON.stringify(packNeedList(list())));
    expect(unpackNeedList(stored)).toEqual(list());
  });

  it('a list without followers keys reads back without keys', () => {
    const { keys: _keys, ...plain } = list();
    void _keys;
    const stored = JSON.parse(JSON.stringify(packNeedList(plain)));
    expect(unpackNeedList(stored)).toEqual(plain);
  });

  it('a stored value of the wrong shape is a miss', () => {
    expect(unpackNeedList(undefined)).toBeUndefined();
    expect(unpackNeedList({ ids: 'x' })).toBeUndefined();
  });

  it('the key changes with the index, the filters and the dedupe flag', () => {
    const q = { bool: { filter: [{ term: { tenant_id: 't' } }] } };
    const base = needListCacheKey('idx1', q, false);
    expect(needListCacheKey('idx1', q, false)).toBe(base);
    expect(needListCacheKey('idx2', q, false)).not.toBe(base);
    expect(needListCacheKey('idx1', q, true)).not.toBe(base);
    expect(
      needListCacheKey(
        'idx1',
        { bool: { filter: [{ term: { tenant_id: 'u' } }] } },
        false,
      ),
    ).not.toBe(base);
  });
});
