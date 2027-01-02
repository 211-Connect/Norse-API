import { copiesOf, decidedListFrom, foldInfoOf, pageOf } from './decided-list';

const facts = { list: 'best' as const };
const keys: Record<string, string> = { a: 'A', a2: 'A', b: 'B', b2: 'B' };
const listOf = (copies: [string, string[]][], ids = ['a', 'b']) =>
  decidedListFrom({
    ids,
    keyOf: (id) => keys[id] ?? id,
    publicId: (key) => `p-${key}`,
    followersByKey: new Map([['A', ['a2']]]),
    locationsByKey: copies,
    facts,
  });

describe('decided list', () => {
  it('holds each kept service under its public id, never its key', () => {
    expect(
      listOf([
        ['A', ['a', 'a2']],
        ['B', ['b']],
      ]),
    ).toEqual({
      services: [
        { groupId: 'p-A', shownId: 'a', followers: ['a2'] },
        { groupId: 'p-B', shownId: 'b', followers: [] },
      ],
      facts,
    });
  });

  it.each<[string, [string, string[]][]]>([
    [
      'a copy that is no follower',
      [
        ['A', ['a', 'a2']],
        ['B', ['b', 'b2']],
      ],
    ],
    [
      'a service that a filter removed',
      [
        ['A', ['a', 'a2']],
        ['B', ['b']],
        ['C', ['c']],
      ],
    ],
  ])('keeps the copies when they hold %s', (_name, copies) => {
    const list = listOf(copies);
    expect(list.copies).toEqual(
      copies.map(([key, ids]) => ({ groupId: `p-${key}`, ids })),
    );
    expect(copiesOf(list)).toBe(list.copies);
  });

  it('reads the copies from the services when they are the same', () => {
    expect(
      copiesOf(
        listOf([
          ['A', ['a', 'a2']],
          ['B', ['b']],
        ]),
      ),
    ).toEqual([
      { groupId: 'p-A', ids: ['a', 'a2'] },
      { groupId: 'p-B', ids: ['b'] },
    ]);
  });

  it('gives a page of the services, or of the locations', () => {
    const list = listOf([]);
    expect(pageOf(list, 2, 1)).toEqual({ ids: ['b'], total: 2 });
    expect(pageOf({ ...list, locations: ['a2', 'b', 'a'] }, 1, 2)).toEqual({
      ids: ['a2', 'b'],
      total: 3,
    });
  });

  it('gives the fold of one page, keyed by public id', () => {
    const info = foldInfoOf(listOf([]), ['a'], 2);
    expect(info.keyOfDoc.get('a2')).toBe('p-A');
    expect(info.followersByKey.get('p-A')).toEqual(['a2']);
    expect(info.takeByKey?.get('p-A')).toBe(2);
    expect(info.windowShownLocations).toEqual(['a']);
    expect(info.publicKey('p-A')).toBe('p-A');
    expect(info.degraded).toBe(false);
  });
});
