import { contactKeysOf, dropRepeatedLines } from './line-dedupe';

describe('contactKeysOf', () => {
  it('keys a phone by its digits', () => {
    expect(contactKeysOf({ phone: '1 (800) 273-8255' })).toContain(
      'p:8002738255',
    );
    expect(contactKeysOf({ phone: '(800) 273-8255' })).toContain(
      'p:8002738255',
    );
  });

  it('keys a url by host and path, ignoring scheme, www, query and trailing slash', () => {
    expect(
      contactKeysOf({ url: 'https://www.Example.org/crisis/?utm=1' }),
    ).toContain('u:example.org/crisis');
  });

  it('gives no key for a short number or a bare host', () => {
    expect(
      contactKeysOf({ phone: '711', url: 'https://example.org/' }),
    ).toEqual([]);
  });

  it('gives no key when the fields are missing', () => {
    expect(contactKeysOf({})).toEqual([]);
    expect(contactKeysOf(null)).toEqual([]);
  });
});

describe('dropRepeatedLines', () => {
  const sources = new Map<string, unknown>([
    ['a', { phone: '988' + '0000000', url: 'https://x.org/a' }],
    ['b', { phone: '(988) 000-0000', url: 'https://y.org/b' }],
    ['c', { phone: '555-111-2222', url: 'https://y.org/b/' }],
    ['d', { phone: '555-999-0000', url: 'https://z.org/d' }],
  ]);

  it('keeps the first record and drops later ones that share a phone or url with a kept record', () => {
    expect(dropRepeatedLines(['a', 'b', 'c', 'd'], sources)).toEqual([
      'a',
      'c',
      'd',
    ]);
  });

  it('keeps a record with no source', () => {
    expect(dropRepeatedLines(['a', 'zz'], sources)).toEqual(['a', 'zz']);
  });

  describe('with the service of each record', () => {
    const service: Record<string, string> = { a1: 'a', a2: 'a' };
    const serviceOf = (id: string) => service[id];

    it('keeps the first location of a service', () => {
      expect(
        dropRepeatedLines(['a1', 'a2', 'x'], new Map(), serviceOf),
      ).toEqual(['a1', 'x']);
    });

    it('a dropped location does not drop another service with its phone', () => {
      const phones = new Map([
        ['a2', { phone: '555-111-2222' }],
        ['x', { phone: '555-111-2222' }],
      ]);
      expect(dropRepeatedLines(['a1', 'a2', 'x'], phones, serviceOf)).toEqual([
        'a1',
        'x',
      ]);
    });

    it('a repeated line does not drop the other location of its service', () => {
      const phones = new Map([
        ['x', { phone: '555-111-2222' }],
        ['a1', { phone: '555-111-2222' }],
      ]);
      expect(dropRepeatedLines(['x', 'a1', 'a2'], phones, serviceOf)).toEqual([
        'x',
        'a2',
      ]);
    });
  });
});
