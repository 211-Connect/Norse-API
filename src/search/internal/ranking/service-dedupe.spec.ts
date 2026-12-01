import {
  pickShown,
  serviceKeyOf,
  toServiceItemWeights,
  toServiceList,
} from './service-dedupe';

describe('serviceKeyOf', () => {
  it('uses a non-empty string service_id', () => {
    expect(serviceKeyOf('doc-1', { service_id: 'svc-1' })).toBe('svc-1');
  });

  it.each([
    ['no source', undefined],
    ['null source', null],
    ['no service_id', { name: 'x' }],
    ['empty service_id', { service_id: '' }],
    ['numeric service_id', { service_id: 7 }],
  ])('falls back to the doc id with %s', (_label, source) => {
    expect(serviceKeyOf('doc-1', source)).toBe('doc-1');
  });
});

describe('toServiceList', () => {
  it('maps ids to keys and keeps the first occurrence in order', () => {
    const keys = new Map([
      ['a', 'S'],
      ['b', 'S'],
      ['c', 'T'],
    ]);
    expect(toServiceList(['a', 'c', 'b'], keys)).toEqual(['S', 'T']);
  });

  it('uses the id when no key is known', () => {
    expect(toServiceList(['x', 'a'], new Map([['a', 'S']]))).toEqual([
      'x',
      'S',
    ]);
  });
});

describe('toServiceItemWeights', () => {
  it('gives a key the weight of its first-occurring doc', () => {
    const keys = new Map([
      ['a', 'S'],
      ['b', 'S'],
    ]);
    const weights = new Map([
      ['a', 2],
      ['b', 5],
      ['c', 3],
    ]);
    const result = toServiceItemWeights(['a', 'b', 'c'], keys, weights);
    expect(result?.get('S')).toBe(2);
    expect(result?.get('c')).toBe(3);
  });

  it('returns undefined without weights', () => {
    expect(toServiceItemWeights(['a'], new Map())).toBeUndefined();
  });
});

describe('pickShown', () => {
  const docRank = new Map([
    ['a', 3],
    ['b', 1],
  ]);

  it('picks the nearest copy that has a map point', () => {
    expect(
      pickShown({
        key: 'S',
        copiesNearestFirst: ['b', 'a'],
        docRank,
        seenCopies: ['a', 'b'],
      }),
    ).toBe('b');
  });

  it('picks the best fused seen copy when no copy has a point', () => {
    expect(pickShown({ key: 'S', docRank, seenCopies: ['a', 'b'] })).toBe('b');
  });

  it('picks the first seen copy when none has a rank', () => {
    expect(
      pickShown({ key: 'S', docRank: new Map(), seenCopies: ['z', 'y'] }),
    ).toBe('z');
  });

  it('returns the key when nothing is known', () => {
    expect(pickShown({ key: 'S', docRank, seenCopies: [] })).toBe('S');
  });
});
