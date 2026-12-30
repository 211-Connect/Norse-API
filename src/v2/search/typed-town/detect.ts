import type { RegionSummaryDto } from 'src/region/internal';
import { withinOneEdit } from 'src/search/internal/text-matching/word-match';
import {
  isKeySlip,
  SPELL_MIN_FREQ,
  SPELL_MIN_WORD,
  SPELL_TENANT_RATIO,
} from 'src/search/internal/text-matching/word-rarity';

export interface Candidate {
  region: RegionSummaryDto;
  primary: string;
  names: string[];
}

export interface TownMatch {
  region: RegionSummaryDto;
  matched_text: string;
}

export type TownResolution =
  | { kind: 'none' }
  | {
      kind: 'apply';
      region: RegionSummaryDto;
      matched_text: string;
      street?: true;
    }
  | {
      kind: 'offer';
      reason: 'weak_match' | 'several_places';
      options: TownMatch[];
    };

export type AppliedTown = Extract<TownResolution, { kind: 'apply' }>;

export interface TownSlices {
  names: string[];
  zips: string[];
}

const MAX_WORDS = 40;
const MAX_SLICE_WORDS = 3;
const HOUSE_NUMBER_AND_WORDS = /(?<= )\d+(?: (?!\d+(?: |$))\S+)+$/;
const CENSUS_SUFFIXES = new Set(['city', 'town', 'cdp', 'village']);

export const COMMON_CITY_SHARE_MAX = 0.05;
export const STREET_WORD_SHARE_MIN = 0.5;
export const SHARE_CONFIDENCE_Z = 1.64;

/**
 * Lower case, no accents, no apostrophes or punctuation, `saint` and `st.` as
 * `st`, single spaces. Used on the query and on Region names.
 */
export function foldName(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’‘`]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\bsaint\b/g, 'st')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The folded words of the text, at most 40. */
export function queryWords(text: string): string[] {
  return (foldName(text).match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, MAX_WORDS);
}

const trailingPunctuation = (token: string): string =>
  /\p{Po}+$/u.exec(token)?.[0] ?? '';

/**
 * The text without the town words, and without the one word just before the
 * town if `isLead` accepts it ("in"). A comma or period after the town stays
 * between the words around it, because the danger check reads each clause on
 * its own. A symbol such as an emoji stays too.
 */
export function withoutTownText(
  text: string,
  matchedText: string,
  stateCode?: string,
  isLead: (word: string) => boolean = () => false,
): string {
  const town = matchedText.split(' ');
  const state = stateCode?.toLowerCase();
  const tokens = text.split(/\s+/).filter(Boolean);
  const words = tokens.flatMap((token, at) =>
    queryWords(token).map((word) => ({ word, at })),
  );
  const dropped = new Set<number>();
  for (let i = 0; i + town.length <= words.length; i++) {
    if (town.every((word, k) => words[i + k].word === word)) {
      town.forEach((_, k) => dropped.add(i + k));
      if (i > 0 && isLead(words[i - 1].word)) dropped.add(i - 1);
      const next = i + town.length;
      if (state && words[next]?.word === state) dropped.add(next);
    }
  }
  const kept: string[] = [];
  let separator = '';
  tokens.forEach((token, at) => {
    const own = words.flatMap((w, i) => (w.at === at ? [i] : []));
    const touched = own.some((i) => dropped.has(i));
    const parts = touched
      ? [
          ...own.filter((i) => !dropped.has(i)).map((i) => words[i].word),
          ...(token.match(/\p{S}+/gu) ?? []),
        ]
      : [token];
    if (parts.length > 0) {
      if (kept.length > 0) kept[kept.length - 1] += separator;
      kept.push(...parts);
      separator = '';
    }
    if (touched) separator = trailingPunctuation(token) || separator;
  });
  return kept.join(' ');
}

/** The 1 to 3 word slices of the words (once each) and the 5-digit tokens. */
export function townSlices(words: readonly string[]): TownSlices {
  const names = new Set<string>();
  for (let length = 1; length <= MAX_SLICE_WORDS; length++) {
    for (let i = 0; i + length <= words.length; i++) {
      const slice = words.slice(i, i + length);
      if (length === 1 && /^\d+$/.test(slice[0])) continue;
      names.add(slice.join(' '));
    }
  }
  const zips = new Set(words.filter((w) => /^\d{5}$/.test(w)));
  return { names: [...names], zips: [...zips] };
}

function withoutLastWord(folded: string, drop: (word: string) => boolean) {
  const parts = folded.split(' ');
  return parts.length > 1 && drop(parts[parts.length - 1])
    ? parts.slice(0, -1).join(' ')
    : folded;
}

// Mirrors dagster-data-orchestration tests/test_census_places_normalization.py and tests/test_regions_seed_index.py. If those records change, change these and recheck toCandidate. Linked from architecture-docs INTEG-023.
/**
 * A Candidate from a Region and its raw name and aliases: folded, with the
 * state code (`, WA`) removed, the census suffix (`city`, `town`, `cdp`,
 * `village`) removed from aliases only, and `county` removed on a county.
 */
export function toCandidate(
  region: RegionSummaryDto,
  rawNames: readonly string[],
): Candidate {
  if (region.type === 'zip') {
    const digits = region.id.replace(/^zip:/, '');
    return { region, primary: digits, names: [digits] };
  }
  const drop =
    region.type === 'county'
      ? (word: string) => word === 'county'
      : (word: string) => CENSUS_SUFFIXES.has(word);
  const names = new Set<string>();
  rawNames.forEach((raw, index) => {
    const folded = foldName(raw.replace(/,\s*[A-Za-z]{2}\s*$/, ''));
    if (!folded) return;
    const isAlias = index > 0;
    names.add(
      isAlias || region.type === 'county'
        ? withoutLastWord(folded, drop)
        : folded,
    );
  });
  const primary = foldName(region.name.replace(/,\s*[A-Za-z]{2}\s*$/, ''));
  if (primary) names.add(primary);
  return { region, primary, names: [...names] };
}

export type NameKind = 'common' | 'unsure' | 'town';

export interface NameEvidence {
  kind: NameKind;
  cityDocs: number;
}

export function shareBound(
  city: number,
  total: number,
  side: 'lower' | 'upper',
): number {
  if (total === 0) return side === 'upper' ? 1 : 0;
  const z2 = SHARE_CONFIDENCE_Z * SHARE_CONFIDENCE_Z;
  const p = city / total;
  const d = 1 + z2 / total;
  const m = p + z2 / (2 * total);
  const r =
    SHARE_CONFIDENCE_Z *
    Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total));
  return (side === 'upper' ? m + r : m - r) / d;
}

export function shareKind(city: number, text: number): NameKind {
  const total = city + text;
  if (shareBound(city, total, 'upper') < COMMON_CITY_SHARE_MAX) return 'common';
  if (shareBound(city, total, 'lower') < COMMON_CITY_SHARE_MAX) return 'unsure';
  return 'town';
}

export function nameEvidence(
  slice: string,
  cityDocs: ReadonlyMap<string, number>,
  wordDocs: Readonly<Record<string, number>> | null,
): NameEvidence {
  const city = cityDocs.get(slice) ?? 0;
  if (!wordDocs) return { kind: 'unsure', cityDocs: city };
  let text = Infinity;
  for (const word of slice.split(' ')) {
    const docs = wordDocs[word];
    if (docs === undefined) return { kind: 'common', cityDocs: city };
    text = Math.min(text, docs);
  }
  if (![city, text].every((n) => Number.isFinite(n) && n >= 0)) {
    return { kind: 'unsure', cityDocs: 0 };
  }
  return { kind: shareKind(city, text), cityDocs: city };
}

export interface WordUse {
  address: number;
  text: number;
}

export function wordsFromHouseNumber(
  words: readonly string[],
  matchedText: string,
): string[] {
  const text = ` ${words.join(' ')} `;
  const townAt = text.lastIndexOf(` ${matchedText} `);
  const before = text.slice(0, Math.max(0, townAt));
  return HOUSE_NUMBER_AND_WORDS.exec(before)?.[0].split(' ') ?? [];
}

const PLACE_LEAD_WORDS: Readonly<Record<string, ReadonlySet<string>>> = {
  en: new Set(['in', 'near', 'for', 'at']),
  es: new Set(['en', 'para']),
};

export function placeLeadOf(lang: string): (word: string) => boolean {
  const leads = PLACE_LEAD_WORDS[lang.slice(0, 2).toLowerCase()];
  return (word) => leads?.has(word) ?? false;
}

export function withoutTrailingLeads(
  span: readonly string[],
  lang: string,
): string[] {
  const isLead = placeLeadOf(lang);
  let end = span.length;
  while (end > 0 && isLead(span[end - 1])) end--;
  return span.slice(0, end);
}

export function isStreet(
  span: readonly string[],
  uses: ReadonlyMap<string, WordUse>,
): boolean {
  const street = span.slice(1).map((word) => uses.get(word));
  const last = street[street.length - 1];
  return (
    last !== undefined &&
    shareBound(last.address, last.address + last.text, 'lower') >
      STREET_WORD_SHARE_MIN &&
    street.every((use) => use && shareKind(use.address, use.text) !== 'common')
  );
}

interface Hit {
  start: number;
  region: RegionSummaryDto;
  matched_text: string;
  sure: boolean;
  cityDocs: number;
}

/** The places the words name, one hit per Region, by start. */
function placeHits(
  words: readonly string[],
  candidates: readonly Candidate[],
  evidenceOf: (slice: string) => NameEvidence,
): Hit[] {
  const used = new Array<boolean>(words.length).fill(false);
  const hits: Hit[] = [];

  for (let length = MAX_SLICE_WORDS; length >= 1; length--) {
    for (let start = 0; start + length <= words.length; start++) {
      if (used.slice(start, start + length).some(Boolean)) continue;
      const slice = words.slice(start, start + length).join(' ');
      let matches = candidates.filter((c) => c.names.includes(slice));
      if (matches.length === 0) continue;
      const own = matches.filter((c) => c.primary === slice);
      if (own.length > 0) matches = own;
      for (let k = start; k < start + length; k++) used[k] = true;

      const isZip = length === 1 && /^\d{5}$/.test(slice);
      const exempt =
        (isZip && matches.every((c) => c.region.type === 'zip')) ||
        matches.every((c) => c.region.type === 'county' && c.primary === slice);
      let sure = true;
      let cityDocs = 0;
      if (!exempt) {
        const evidence = evidenceOf(slice);
        if (evidence.kind === 'common') continue;
        cityDocs = evidence.cityDocs;
        sure = evidence.kind === 'town' && cityDocs >= 1;
      }
      for (const { region } of matches) {
        hits.push({ start, region, matched_text: slice, sure, cityDocs });
      }
    }
  }

  const byRegion = new Map<string, Hit>();
  for (const hit of [...hits].sort((a, b) => a.start - b.start)) {
    if (!byRegion.has(hit.region.id)) byRegion.set(hit.region.id, hit);
  }
  return [...byRegion.values()];
}

/**
 * Finds the town a query names, from tenant data only. Slices go longest
 * first, left to right, without overlap. A slice that matches a place's own
 * name beats an alias match. A common word is no town. A town applies only
 * when the tenant has a service in it and its city share is sure; a county
 * named in full and a ZIP always apply. Anything else is offered.
 */
export function resolveTown(
  words: readonly string[],
  candidates: readonly Candidate[],
  evidenceOf: (slice: string) => NameEvidence,
): TownResolution {
  const kept = placeHits(words, candidates, evidenceOf);
  const toMatch = ({ region, matched_text }: Hit): TownMatch => ({
    region,
    matched_text,
  });

  if (kept.length === 0) return { kind: 'none' };
  if (kept.length > 1) {
    return {
      kind: 'offer',
      reason: 'several_places',
      options: kept.map(toMatch),
    };
  }
  const [only] = kept;
  return only.sure
    ? { kind: 'apply', ...toMatch(only) }
    : { kind: 'offer', reason: 'weak_match', options: [toMatch(only)] };
}

export interface PlaceName {
  matched_text: string;
  state?: string;
  sure: boolean;
}

function placeNames(hits: readonly Hit[]): PlaceName[] {
  const byName = new Map<string, PlaceName>();
  for (const { matched_text, region, sure } of hits) {
    if (byName.has(matched_text)) continue;
    byName.set(matched_text, { matched_text, state: region.state, sure });
  }
  return [...byName.values()];
}

/**
 * The places the text may name, from names alone: no word counts, so no search
 * is needed. Each is a guess (`sure`) that `confirmedPlaces` checks.
 */
export function possiblePlaces(
  words: readonly string[],
  candidates: readonly Candidate[],
  cityDocs: ReadonlyMap<string, number>,
): PlaceName[] {
  const hits = placeHits(words, candidates, (slice) =>
    nameEvidence(slice, cityDocs, null),
  );
  return placeNames(
    hits
      .filter((hit) => hit.sure || hit.cityDocs >= 1)
      .map((hit) => ({ ...hit, sure: true })),
  );
}

/**
 * The places to read the text without: the sure ones, else a doubtful name
 * that is the only possible place. A doubtful name beside another one stays in
 * the text, because it can be a danger word.
 */
export function confirmedPlaces(
  words: readonly string[],
  candidates: readonly Candidate[],
  evidenceOf: (slice: string) => NameEvidence,
  possible: readonly PlaceName[],
): PlaceName[] {
  const names = placeNames(placeHits(words, candidates, evidenceOf));
  const sure = names.filter((name) => name.sure);
  if (sure.length > 0) return sure;
  return possible.length === 1
    ? names.filter((name) => name.matched_text === possible[0].matched_text)
    : [];
}

export interface Misspelling {
  typed: string;
  town: string;
}

/**
 * The one town the words misspell: a key slip away from a city that enough of
 * the tenant's documents are in, and typed in far fewer documents than that, so
 * a real word is not read as a town. A city name in few documents is no town
 * to offer and hides none. None when the words are near two towns.
 */
export function misspelledTown(
  words: readonly string[],
  cityDocs: ReadonlyMap<string, number>,
  wordDocs: Readonly<Record<string, number>> | null,
): Misspelling | undefined {
  if (!wordDocs) return undefined;
  const towns = new Map(
    [...cityDocs].filter(([, docs]) => docs >= SPELL_MIN_FREQ),
  );
  const found = new Map<string, Misspelling>();
  for (const typed of townSlices(words).names) {
    if (typed.length < SPELL_MIN_WORD || towns.has(typed)) continue;
    const typedDocs = Math.min(
      ...typed.split(' ').map((word) => wordDocs[word] ?? Infinity),
    );
    for (const [town, docs] of towns) {
      if (
        docs >= SPELL_TENANT_RATIO * typedDocs &&
        withinOneEdit(typed, town) &&
        isKeySlip(typed, town)
      ) {
        found.set(town, { typed, town });
      }
    }
  }
  return found.size === 1 ? [...found.values()][0] : undefined;
}
