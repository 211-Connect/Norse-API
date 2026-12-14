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
});
