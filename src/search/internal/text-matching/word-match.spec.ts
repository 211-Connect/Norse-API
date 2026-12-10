import {
  fixTypos,
  holdsAllWords,
  queryTokens,
  withinEdits,
  withinOneEdit,
} from './word-match';

describe('holdsAllWords', () => {
  it('a word, or the start of one with 4+ letters', () => {
    expect(holdsAllWords(['seat'], 'Seattle Org')).toBe(true);
    expect(holdsAllWords(['sea'], 'Seattle Org')).toBe(false);
    expect(holdsAllWords(['food', 'bank'], 'Ballard Food Bank')).toBe(true);
    expect(holdsAllWords(['food', 'bank'], 'Ballard Food Pantry')).toBe(false);
  });
  it('no query token: false', () => {
    expect(holdsAllWords([], 'YMCA')).toBe(false);
    expect(holdsAllWords(['a'], 'A')).toBe(false);
  });
});

describe('queryTokens, withinOneEdit', () => {
  it('queryTokens: request words and ZIP codes are out', () => {
    expect(queryTokens(['i', 'need', 'food', '98101'])).toEqual(['food']);
  });
  it('withinOneEdit: insert, delete, substitute, swap', () => {
    expect(withinOneEdit('foood', 'food')).toBe(true);
    expect(withinOneEdit('fod', 'food')).toBe(true);
    expect(withinOneEdit('fuod', 'food')).toBe(true);
    expect(withinOneEdit('fodo', 'food')).toBe(true);
    expect(withinOneEdit('fxxd', 'food')).toBe(false);
  });
});

describe('withinEdits', () => {
  it.each([
    ['pantry', 'pantry', 0, true],
    ['pantry', 'pantyr', 1, true],
    ['pantry', 'pantyr', 0, false],
    ['neighborhood', 'neighbourhood', 1, true],
    ['neighborhood', 'neighbrhod', 2, true],
    ['neighborhood', 'neighbrhd', 2, false],
    ['abcdefgh', 'abxdefxh', 2, true],
    ['abcdefgh', 'abxdxfxh', 2, false],
    ['pantry', 'pantry plus', 2, false],
    ['', '', 0, true],
    ['', 'ab', 2, true],
    ['', 'abc', 2, false],
  ])('%s vs %s within %i: %s', (a, b, max, expected) => {
    expect(withinEdits(a, b, max)).toBe(expected);
  });
});

describe('fixTypos', () => {
  const texts = ['Drop-in center for homeless adults', 'Free lawyer clinic'];
  it('puts right an unknown word one edit from a word of the texts', () => {
    expect(fixTypos(['homless'], ['homless'], texts)).toEqual(['homeless']);
    expect(fixTypos(['lawer', 'help'], ['lawer', 'help'], texts)).toEqual([
      'lawyer',
      'help',
    ]);
  });
  it('keeps a known word, a short word and a word with no near match', () => {
    expect(fixTypos(['center'], ['center'], texts)).toEqual(['center']);
    expect(fixTypos(['fre'], ['fre'], texts)).toEqual(['fre']);
    expect(fixTypos(['blorp'], ['blorp'], texts)).toEqual(['blorp']);
  });
  it('only words named unknown change', () => {
    expect(fixTypos(['homless'], [], texts)).toEqual(['homless']);
  });
});
