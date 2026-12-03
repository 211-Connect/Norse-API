import { STATE_NAMES } from 'src/region/internal';
import type { RegionSummaryDto } from 'src/region/internal';

export interface Candidate {
  region: RegionSummaryDto;
  names: string[];
}

export interface TownMatch {
  region: RegionSummaryDto;
  matched_text: string;
}

export type TownResolution =
  | { kind: 'none' }
  | { kind: 'apply'; region: RegionSummaryDto; matched_text: string }
  | {
      kind: 'offer';
      reason: 'weak_match' | 'several_places';
      options: TownMatch[];
    };

export interface TownSlices {
  names: string[];
  zips: string[];
}

const MAX_WORDS = 40;
const MAX_SLICE_WORDS = 3;
const CENSUS_SUFFIXES = new Set(['city', 'town', 'cdp', 'village']);

const CUES = [
  ['in'],
  ['near'],
  ['around'],
  ['at'],
  ['en'],
  ['cerca', 'de'],
  ['cerca'],
  ['por'],
];

const COMMON_WORD_CUES = CUES.filter(
  (cue) => cue[0] !== 'at' && cue[0] !== 'around',
);

const WA_WORDS = [['wa'], ['washington'], ['wa', 'state']];

export const COMMON_CITY_SHARE_MAX = 0.05;
export const COMMON_MIN_TEXT_DOCS = 20;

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
    return { region, names: [region.id.replace(/^zip:/, '')] };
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
  return { region, names: [...names] };
}

function startsWith(
  words: readonly string[],
  at: number,
  sequence: readonly string[],
): boolean {
  return sequence.every((word, k) => words[at + k] === word);
}

function startsWithAny(
  words: readonly string[],
  at: number,
  sequences: readonly (readonly string[])[],
): boolean {
  return sequences.some((sequence) => startsWith(words, at, sequence));
}

function endsWith(
  words: readonly string[],
  end: number,
  sequence: readonly string[],
): boolean {
  return (
    end >= sequence.length && startsWith(words, end - sequence.length, sequence)
  );
}

function stateWords(state: string): string[][] {
  const words: string[][] = [[state.toLowerCase()]];
  const name = STATE_NAMES[state];
  if (name) words.push(foldName(name).split(' '));
  return [...words, ...WA_WORDS];
}

function contentEnd(words: readonly string[], noise: string[][]): number {
  let end = words.length;
  for (;;) {
    const trailing = noise.find((sequence) => endsWith(words, end, sequence));
    if (!trailing || end === trailing.length) return end;
    end -= trailing.length;
  }
}

function hasCue(
  words: readonly string[],
  start: number,
  end: number,
  state: string,
): boolean {
  const before = CUES.some((cue) => endsWith(words, start, cue));
  return before || startsWithAny(words, end, stateWords(state));
}

function isEdge(
  words: readonly string[],
  start: number,
  end: number,
  state: string,
): boolean {
  const last = contentEnd(words, stateWords(state));
  return start === 0 || end === last;
}

type Strength = 'strong' | 'weak' | 'ignored';

function commonWordStrength(
  words: readonly string[],
  start: number,
  end: number,
  state: string,
): Strength {
  const stateAfter = startsWithAny(words, end, stateWords(state));
  const placeCueBefore = COMMON_WORD_CUES.some((cue) =>
    endsWith(words, start, cue),
  );
  const last = contentEnd(words, stateWords(state));
  return placeCueBefore && (stateAfter || end === last) ? 'weak' : 'ignored';
}

function placeStrength(
  words: readonly string[],
  slice: string,
  start: number,
  end: number,
  state: string,
  isCommon: (slice: string) => boolean,
): Strength {
  if (isCommon(slice)) {
    return commonWordStrength(words, start, end, state);
  }
  return hasCue(words, start, end, state) || isEdge(words, start, end, state)
    ? 'strong'
    : 'weak';
}

interface Hit {
  start: number;
  region: RegionSummaryDto;
  matched_text: string;
  strength: Strength;
}

function named(
  candidates: readonly Candidate[],
  type: string,
  slice: string,
): Candidate[] {
  return candidates.filter(
    (c) => c.region.type === type && c.names.includes(slice),
  );
}

/**
 * Finds the town a query names. Slices go longest first, left to right,
 * without overlap. A common word is no town; a weak
 * or ambiguous match is offered, never applied.
 */
export function resolveTown(
  words: readonly string[],
  candidates: readonly Candidate[],
  isCommon: (slice: string) => boolean,
): TownResolution {
  const used = new Array<boolean>(words.length).fill(false);
  const hits: Hit[] = [];

  for (let length = MAX_SLICE_WORDS; length >= 1; length--) {
    for (let start = 0; start + length <= words.length; start++) {
      if (used.slice(start, start + length).some(Boolean)) continue;
      const slice = words.slice(start, start + length).join(' ');
      const isZip = length === 1 && /^\d{5}$/.test(slice);
      const isCounty = !isZip && words[start + length] === 'county';
      const matches = isZip
        ? named(candidates, 'zip', slice)
        : named(candidates, isCounty ? 'county' : 'place', slice);
      if (matches.length === 0) continue;

      const end = start + length + (isCounty ? 1 : 0);
      const text = words.slice(start, end).join(' ');
      let kept = false;
      for (const { region } of matches) {
        const strength: Strength =
          isZip || isCounty
            ? 'strong'
            : placeStrength(words, slice, start, end, region.state, isCommon);
        if (strength !== 'ignored') {
          hits.push({ start, region, matched_text: text, strength });
          kept = true;
        }
      }
      if (kept || isCommon(slice)) {
        for (let k = start; k < end; k++) used[k] = true;
      }
    }
  }

  const byRegion = new Map<string, Hit>();
  for (const hit of [...hits].sort((a, b) => a.start - b.start)) {
    if (!byRegion.has(hit.region.id)) byRegion.set(hit.region.id, hit);
  }
  const kept = [...byRegion.values()];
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
  return only.strength === 'strong'
    ? { kind: 'apply', ...toMatch(only) }
    : { kind: 'offer', reason: 'weak_match', options: [toMatch(only)] };
}

/** True when a named org holds the matched text as whole words. */
export function townInOrg(
  matchedText: string,
  orgNames: readonly string[],
): boolean {
  const needle = ` ${foldName(matchedText)} `;
  return orgNames.some((name) => ` ${foldName(name)} `.includes(needle));
}

/**
 * True when the slice is mostly a plain word in the tenant's documents: it
 * appears in at least COMMON_MIN_TEXT_DOCS of them and the share of those that
 * hold it as a city is under COMMON_CITY_SHARE_MAX. Without counts, false.
 */
export function isCommonName(
  slice: string,
  cityDocs: ReadonlyMap<string, number>,
  wordDocs: Readonly<Record<string, number>> | null,
): boolean {
  if (!wordDocs) return false;
  let text = Infinity;
  for (const word of slice.split(' ')) {
    const docs = wordDocs[word];
    if (docs === undefined) return true;
    text = Math.min(text, docs);
  }
  const city = cityDocs.get(slice) ?? 0;
  return (
    text >= COMMON_MIN_TEXT_DOCS && city / (city + text) < COMMON_CITY_SHARE_MAX
  );
}
