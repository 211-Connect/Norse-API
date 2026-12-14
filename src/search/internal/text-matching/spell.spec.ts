import { applyCorrections, pickCorrection } from './word-rarity';

const pick = (over: Partial<Parameters<typeof pickCorrection>[0]>) =>
  pickCorrection({
    word: 'homless',
    tenantDocs: 0,
    indexDocs: 0,
    lang: 'en',
    options: [{ text: 'homeless', freq: 5221 }],
    ...over,
  });

describe('pickCorrection', () => {
  it('takes the most frequent suggestion', () => {
    expect(
      pick({
        options: [
          { text: 'holmes', freq: 227 },
          { text: 'homeless', freq: 5221 },
        ],
      }),
    ).toBe('homeless');
  });

  it('keeps a word the index uses often next to the suggestion', () => {
    expect(
      pick({
        indexDocs: 604,
        options: [{ text: 'pittsburg', freq: 900 }],
      }),
    ).toBeNull();
  });

  it('leaves a word that the suggestion only adds letters to', () => {
    expect(
      pick({ word: 'broke', options: [{ text: 'broken', freq: 900 }] }),
    ).toBeNull();
  });

  it.each([
    ['stole', 'store'],
    ['forgot', 'forget'],
    ['dinero', 'diners'],
  ])('keeps %s, which is no key slip from %s', (word, other) => {
    expect(pick({ word, options: [{ text: other, freq: 900 }] })).toBeNull();
  });

  it.each([
    ['homless', 'homeless'],
    ['shleter', 'shelter'],
    ['suicude', 'suicide'],
    ['majjor', 'major'],
  ])('corrects the key slip %s to %s', (word, other) => {
    expect(pick({ word, options: [{ text: other, freq: 900 }] })).toBe(other);
  });

  it('never suggests a function word or a rare word', () => {
    expect(
      pick({
        options: [
          { text: 'for', freq: 46049 },
          { text: 'homies', freq: 4 },
        ],
      }),
    ).toBeNull();
  });
});

describe('applyCorrections', () => {
  it('replaces whole words only and keeps the rest of the text', () => {
    expect(
      applyCorrections('Homless help, near homlessness?', {
        homless: 'homeless',
      }),
    ).toBe('homeless help, near homlessness?');
  });
});
