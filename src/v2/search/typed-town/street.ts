import type { ForwardGeocodeResponseDto } from 'src/geocoding/dto/geocoding.dto';
import { functionWordsFor } from 'src/search/internal/text-matching/function-words';
import {
  foldName,
  placeLeadOf,
  shareBound,
  shareKind,
  STREET_WORD_SHARE_MIN,
  type WordSpan,
  type WordUse,
} from './detect';

export interface AddressSpan extends WordSpan {
  streetTo: number;
}

export type AddressHit = Pick<
  ForwardGeocodeResponseDto,
  | 'address'
  | 'coordinates'
  | 'place_type'
  | 'place'
  | 'postcode'
  | 'district'
  | 'state_code'
>;

const MAX_STREET_WORDS = 6;
const MIN_STREET_WORDS = 2;
const isNumber = (word: string): boolean => /^\d+$/.test(word);

const isStreetWord = (use: WordUse | undefined): boolean =>
  use !== undefined &&
  shareBound(use.address, use.address + use.text, 'lower') >
    STREET_WORD_SHARE_MIN;

const isTextWord = (use: WordUse | undefined): boolean =>
  !use || shareKind(use.address, use.text) === 'common';

function streetEnds(
  words: readonly string[],
  places: readonly WordSpan[],
  lang: string,
): number[] {
  const isLead = placeLeadOf(lang);
  const inPlace = (at: number) =>
    places.some(({ from, to }) => from <= at && at < to);
  const beforePlace = places.map(({ from }) => {
    let end = from;
    while (end > 0 && isLead(words[end - 1])) end--;
    return end;
  });
  return [...new Set([words.length, ...beforePlace])]
    .filter((end) => end >= MIN_STREET_WORDS && !inPlace(end - 1))
    .sort((a, b) => b - a);
}

export function streetCandidateWords(
  words: readonly string[],
  places: readonly WordSpan[],
  lang: string,
): string[] {
  return [
    ...new Set(
      streetEnds(words, places, lang).flatMap((end) =>
        words.slice(Math.max(0, end - MAX_STREET_WORDS), end),
      ),
    ),
  ];
}

function addressEnd(
  streetTo: number,
  places: readonly WordSpan[],
  words: readonly string[],
  lang: string,
): number {
  const isLead = placeLeadOf(lang);
  let start = streetTo;
  while (start < words.length && isLead(words[start])) start++;
  let next = places.find(({ from }) => from === start);
  let to = streetTo;
  while (next) {
    to = next.to;
    next = places.find(({ from }) => from === to || from === to + 1);
  }
  return to;
}

export function findStreet(
  words: readonly string[],
  places: readonly WordSpan[],
  uses: ReadonlyMap<string, WordUse>,
  lang: string,
): AddressSpan | undefined {
  const smallWords = functionWordsFor(lang);
  const isPart = (word: string) =>
    !smallWords?.has(word) && !isTextWord(uses.get(word));
  for (const streetTo of streetEnds(words, places, lang)) {
    const last = words[streetTo - 1];
    if (isNumber(last) || !isStreetWord(uses.get(last))) continue;
    const first = Math.max(0, streetTo - MAX_STREET_WORDS);
    let from = streetTo - 1;
    while (from > first && !isNumber(words[from])) {
      const word = words[from - 1];
      if (!isNumber(word) && !isPart(word)) break;
      from--;
    }
    if (streetTo - from >= MIN_STREET_WORDS) {
      return { from, streetTo, to: addressEnd(streetTo, places, words, lang) };
    }
  }
  return undefined;
}

function shortens(short: string, full: string): boolean {
  if (short === full) return true;
  if (/\d/.test(short) || short[0] !== full[0]) return false;
  let at = 0;
  for (const letter of full) if (letter === short[at]) at++;
  return at === short.length;
}

const streetNameOf = (hit: AddressHit): string => hit.address.split(',')[0];

function wordsLeftOver(
  typed: readonly string[],
  hit: AddressHit,
): number | undefined {
  const left = foldName(streetNameOf(hit)).split(' ');
  for (const word of typed) {
    const at = left.findIndex((full) => shortens(word, full));
    if (at < 0) return undefined;
    left.splice(at, 1);
  }
  return left.length;
}

function fitting(typed: readonly string[], hits: readonly AddressHit[]) {
  const byName = new Map<string, { hit: AddressHit; left: number }>();
  for (const hit of hits) {
    const left = wordsLeftOver(typed, hit);
    if (left === undefined || byName.has(streetNameOf(hit))) continue;
    byName.set(streetNameOf(hit), { hit, left });
  }
  return [...byName.values()];
}

export function addressHits(
  street: readonly string[],
  hits: readonly AddressHit[],
): { sure?: AddressHit; offers: AddressHit[] } {
  const addresses = hits.filter(({ place_type }) =>
    place_type?.includes('address'),
  );
  const whole = fitting(street, addresses);
  const exact = whole.filter(({ left }) => left === 0);
  const [only, second] = exact.length > 0 ? exact : whole;
  if (only && !second) return { sure: only.hit, offers: [] };
  const offered =
    whole.length > 0 || !isNumber(street[0])
      ? whole
      : fitting(street.slice(1), addresses);
  return { offers: offered.map(({ hit }) => hit) };
}

export const startsWithHouseNumber = (
  words: readonly string[],
  { from }: AddressSpan,
): boolean => isNumber(words[from]);
