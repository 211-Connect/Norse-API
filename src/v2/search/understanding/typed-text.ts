import { functionWordsFor } from 'src/search/internal/text-matching/function-words';
import { contentWords } from 'src/search/internal/text-matching/word-rarity';
import { wordsOfEveryLanguage } from 'src/search/internal/text-matching/words';
import type { EmergencyBand } from '../../rules/types';
import {
  placeLeadOf,
  queryWords as allWords,
  withoutTownText,
  type AppliedTown,
  type PlaceName,
  type TownResolution,
  type TypedPlace,
} from '../typed-town/detect';
import type { TownRun } from '../typed-town/typed-town.service';

// ml-broker rejects classify text longer than 512 characters after stripping
// (422). See ml-broker/src/tasks/search_classification/schemas.py. A longer
// text would turn into error signals and hide the emergency band, so the text
// sent to classify is cut to this length. The search itself uses the full query.
export const CLASSIFY_MAX_TEXT_LENGTH = 512;

/**
 * At most `max` UTF-16 units, never ending on the first half of a surrogate
 * pair: half an emoji is not valid text for ml-broker, and a failed classify
 * hides the emergency band (David, PR #279 review).
 */
export function cutWholeCharacters(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  const splitsPair = last >= 0xd800 && last <= 0xdbff;
  return text.slice(0, splitsPair ? max - 1 : max);
}

// Filler the function-word lists do not hold ("ok" is not a stop word in
// search, so it is kept out of the stop words).
const FILLER_WORDS = wordsOfEveryLanguage('filler');

/**
 * True when the text has a content word: a token with 2 or more letters
 * (Unicode letters; digits-only does not count) that is not a function word of
 * the request language. A language with no list counts any such token. The soft
 * emergency card needs one (Lucas 2026-11-17): "i", "ok", "123" and "?" get no card.
 */
export function hasContentWord(text: string, lang: string): boolean {
  return contentWords(text, lang).some(
    (w) => !FILLER_WORDS.has(w) && /\p{L}.*\p{L}/u.test(w),
  );
}

export type TownOutcome = TownResolution & {
  failed?: true;
  replacedTown?: PlaceName;
};

export const placeNameOf = ({
  matched_text,
  region,
}: AppliedTown): PlaceName => ({
  matched_text,
  state: region.state,
  sure: true,
});

const addressOf = (town: TownOutcome, text: string): PlaceName[] => {
  const { address } = town;
  if (!address) return [];
  return [
    {
      matched_text: allWords(text).slice(address.from, address.to).join(' '),
      ...(town.kind === 'apply' && { state: town.region.state }),
      sure: true,
    },
  ];
};

/** The place is not used, but the words of its street stay known, so they never rank. */
export const addressWordsOnly = ({ address }: TownOutcome): TownOutcome => ({
  kind: 'none',
  ...(address && { address }),
});

export const replacedByPickedPlace = (town: TownOutcome): TownOutcome => ({
  ...addressWordsOnly(town),
  ...(town.kind === 'apply' && { replacedTown: placeNameOf(town) }),
});

const placeWordsOf = (town: TownOutcome, text: string): PlaceName[] => [
  ...(town.kind === 'apply' ? [placeNameOf(town)] : []),
  ...(town.replacedTown ? [town.replacedTown] : []),
  ...addressOf(town, text),
];

export const isAddress = ({ region }: { region: TypedPlace }): boolean =>
  region.type === 'address';

export const holdsAddress = (town: TownOutcome): boolean => {
  if (town.kind === 'none') return false;
  return town.kind === 'apply'
    ? isAddress(town) || (town.offers ?? []).some(isAddress)
    : town.options.some(isAddress);
};

/** A saved list keeps the town it was decided in: it is not looked up again. */
export function townRunOfSavedList(town: AppliedTown): TownRun {
  const places = Promise.resolve([placeNameOf(town)]);
  return { quick: places, places, outcome: Promise.resolve(town) };
}

/** The text without the places and their lead words, the last place first. */
function withoutPlaces(
  text: string,
  places: readonly PlaceName[],
  lang: string,
): string {
  return places.reduceRight(
    (rest, { matched_text, state }) =>
      withoutTownText(rest, matched_text, state, placeLeadOf(lang)),
    text,
  );
}

/** The words of the text beside the places and their lead words. */
function wordsBesidePlace(
  text: string,
  places: readonly PlaceName[],
  lang: string,
): string[] {
  return allWords(withoutPlaces(text, places, lang));
}

export function isPlaceAlone(
  text: string,
  places: readonly PlaceName[],
  lang: string,
): boolean {
  return (
    places.length > 0 &&
    places.every(({ sure }) => sure) &&
    !/\p{S}/u.test(text) &&
    wordsBesidePlace(text, places, lang).length === 0
  );
}

/**
 * The typed place applied, the text holds nothing else and it reads as no
 * emergency: the area is listed like an empty query. Every word counts here,
 * a single digit or letter too.
 */
export function isPlaceOnly(
  text: string,
  town: TownOutcome,
  band: EmergencyBand | undefined,
  lang: string,
): boolean {
  const places = placeWordsOf(town, text);
  if (places.length === 0) return false;
  if (band !== 'none') return false;
  const functionWords = functionWordsFor(lang);
  return wordsBesidePlace(text, places, lang).every(
    (word) => FILLER_WORDS.has(word) || functionWords?.has(word),
  );
}

export function rankingText(
  text: string,
  town: TownOutcome,
  lang: string,
): string {
  const places = placeWordsOf(town, text);
  if (places.length === 0) return text;
  const rest = withoutPlaces(text, places, lang);
  return hasContentWord(rest, lang) ? rest : text;
}

/** The only text the needs, emergency and urgency model reads: each place and one place-lead word (in, near, for, at; es en, para) right before it are out, so a place does not change the danger answer. A text with no other word stays whole. */
export function modelInputText(
  text: string,
  places: readonly PlaceName[],
  lang: string,
): string {
  const rest = withoutPlaces(text, places, lang);
  return allWords(rest).length > 0 ? rest : text;
}
