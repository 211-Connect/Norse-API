import { queryWords, type WordSpan, type WordUse } from './detect';
import { addressHits, findStreet, type AddressHit } from './street';

const USES = new Map<string, WordUse>(
  Object.entries({
    s: [18702, 4285],
    n: [23261, 1459],
    st: [30806, 19501],
    ave: [27128, 1034],
    way: [9000, 2500],
    pl: [314, 12],
    '4th': [9670, 1484],
    broad: [2601, 3695],
    monroe: [900, 700],
    yakima: [228, 2857],
    federal: [700, 5000],
    the: [40, 90000],
    food: [7, 79741],
    clinic: [30, 20000],
    street: [40000, 9000],
    kids: [5, 4807],
    united: [20, 9000],
    drive: [42543, 3414],
    '402': [1222, 230],
    '3': [900, 9000],
    '6500': [90, 5],
    '9500': [80, 3],
  }).map(([word, [address, text]]) => [word, { address, text }]),
);

const spansOf = (words: string[], places: string[]): WordSpan[] =>
  places.flatMap((place) => {
    const size = place.split(' ').length;
    return words.flatMap((_, from) =>
      words.slice(from, from + size).join(' ') === place
        ? [{ from, to: from + size }]
        : [],
    );
  });

const read = (text: string, places: string[] = []) => {
  const words = queryWords(text);
  const found = findStreet(words, spansOf(words, places), USES, 'en');
  return (
    found && {
      street: words.slice(found.from, found.streetTo).join(' '),
      address: words.slice(found.from, found.to).join(' '),
    }
  );
};

describe('findStreet', () => {
  it.each([
    ['food 402 S 4th Ave Yakima', '402 s 4th ave', '402 s 4th ave yakima'],
    ['402 S 4th Ave, Yakima food', '402 s 4th ave', '402 s 4th ave yakima'],
    ['food S 4th Ave in Yakima', 's 4th ave', 's 4th ave in yakima'],
    ['food S 4th Ave', 's 4th ave', 's 4th ave'],
    ['food on Yakima Ave', 'yakima ave', 'yakima ave'],
    ['12 Yakima Ave Yakima', '12 yakima ave', '12 yakima ave yakima'],
    ['3 kids food 402 Broad St Yakima', '402 broad st', '402 broad st yakima'],
  ])('%s', (text, street, address) => {
    expect(read(text, ['yakima'])).toEqual({ street, address });
  });

  it.each([
    ['food 98109 Yakima', 'yakima'],
    ['Yakima food 402 clinic', 'yakima'],
    ['2 food drive Yakima', 'yakima'],
  ])('%s has no street before the town', (text, town) => {
    expect(read(text, [town])).toBeUndefined();
  });

  it('reads a street named like a town', () => {
    expect(read('food 402 N Monroe St Yakima', ['monroe', 'yakima'])).toEqual({
      street: '402 n monroe st',
      address: '402 n monroe st yakima',
    });
  });

  it('takes the ZIP after the town with it', () => {
    expect(
      read('402 Broad St Yakima WA 98901', ['yakima', '98901'])?.address,
    ).toBe('402 broad st yakima wa 98901');
  });

  it('leaves a town that ends in a street word', () => {
    expect(read('food in Federal Way', ['federal way'])).toBeUndefined();
  });

  it.each([
    '4th street clinic',
    'living on the street',
    'united way',
    'food for 3 kids',
    'food drive',
    '6500 9500',
    'food',
    '988',
    '',
  ])('%s has no street', (text) => {
    expect(read(text)).toBeUndefined();
  });
});

const hit = (street: string, place = 'Yakima'): AddressHit => ({
  address: `${street}, ${place}, Washington 98902, United States`,
  coordinates: [-120.51, 46.59],
  place_type: ['address'],
  place,
  state_code: 'WA',
});

const verdict = (typed: string, ...hits: AddressHit[]) => {
  const { sure, offers } = addressHits(queryWords(typed), hits);
  const nameOf = ({ address }: AddressHit) => address.split(',')[0];
  return { sure: sure && nameOf(sure), offers: offers.map(nameOf) };
};

describe('addressHits', () => {
  it.each([
    ['402 S 4th Ave', '402 South 4th Avenue'],
    ['1959 NE Pacific St', '1959 Northeast Pacific Street'],
    ['100 W Lake Blvd', '100 West Lake Boulevard'],
    ['S 4th Ave', 'South 4th Avenue'],
  ])('is sure of %s as %s', (typed, found) => {
    expect(verdict(typed, hit(found)).sure).toBe(found);
  });

  it('offers the street when the house number is not found', () => {
    expect(verdict('9999 S 4th Ave', hit('South 4th Avenue'))).toEqual({
      sure: undefined,
      offers: ['South 4th Avenue'],
    });
  });

  it('offers both when two streets fit', () => {
    expect(
      verdict(
        'Yakima Ave',
        hit('East Yakima Avenue'),
        hit('West Yakima Avenue'),
      ),
    ).toEqual({
      sure: undefined,
      offers: ['East Yakima Avenue', 'West Yakima Avenue'],
    });
  });

  it('prefers the street with no other word', () => {
    expect(
      verdict('Main St', hit('East Main Street'), hit('Main Street')),
    ).toEqual({ sure: 'Main Street', offers: [] });
  });

  it('counts one street with two hits once', () => {
    expect(
      verdict('S 4th Ave', hit('South 4th Avenue'), hit('South 4th Avenue'))
        .sure,
    ).toBe('South 4th Avenue');
  });

  it.each([
    ['12 Nowhere Blvd', hit('West Boulevard South', 'Granger')],
    ['the street', hit("Saint Helen's Street")],
    ['402 S 4th Ave', hit('402 South 14th Avenue')],
    [
      '402 S 4th Ave',
      { ...hit('402 South 4th Avenue'), place_type: ['place'] },
    ],
  ])('drops a hit that is another street: %s', (typed, found) => {
    expect(verdict(typed, found)).toEqual({ sure: undefined, offers: [] });
  });
});
