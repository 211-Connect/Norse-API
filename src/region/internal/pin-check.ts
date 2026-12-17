import { SearchRequest } from '@elastic/elasticsearch/lib/api/types';
import { REGION_GEOMETRY_PATH, REGIONS_INDEX } from './region.constants';

/**
 * Pin check (ISS-3043): for a batch of map pins, is the town the address names
 * near the pin, and is the pin inside the address's ZIP? The geocoding pipeline
 * turns a pin that fails both into an area pin. The route reports facts; the
 * distances and the rule are the caller's.
 *
 * Two searches per batch, because the read-only Elasticsearch guard rejects
 * `_msearch`: one finds the named towns, one answers every pin at once through
 * named clauses (`t3`: pin 3's town is within reach; `zk3`: pin 3's ZIP exists;
 * `z3`: pin 3 is within reach of its ZIP).
 */

export interface PinInput {
  key: string;
  lat: number;
  lng: number;
  city?: string | null;
  state: string;
  zip?: string | null;
}

export interface PinCheckDistances {
  /** How far outside a named town's boundary a pin may be and still count as near. */
  townWithinM: number;
  /** How far outside the ZIP's boundary a pin may be and still count as inside. */
  zipWithinM: number;
}

export interface PinCheckResult {
  key: string;
  /** Every place of that name in the pin's state; within is null when there is none. */
  town: { ids: string[]; within: boolean | null };
  /** within is null when the index has no shape for the ZIP. */
  zip: { id: string | null; found: boolean; within: boolean | null };
}

export interface TownSource {
  id?: string;
  name?: string;
  state?: string;
  aliases?: string[];
}

export interface NearHit {
  id: string;
  matched: string[];
}

/**
 * Candidate places per town search. A batch is at most 200 pins, and a phrase
 * also matches longer names ("Salt Lake" in "North Salt Lake"), so this leaves
 * room for several candidates per name.
 */
export const PIN_CHECK_TOWN_SIZE = 2000;

const ABBREVIATIONS: Record<string, string> = {
  st: 'saint',
  ste: 'sainte',
  mt: 'mount',
  ft: 'fort',
};

const LONG_TO_SHORT: Record<string, string> = Object.fromEntries(
  Object.entries(ABBREVIATIONS).map(([short, long]) => [long, short]),
);

/**
 * A town name folded for an exact comparison: accents, case, apostrophes and
 * periods dropped, hyphens as spaces, and St, Ste, Mt and Ft spelled out, so
 * "St. George" and "Saint George" are the same town.
 */
export function foldTownName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’.]/g, '')
    .replace(/-/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => ABBREVIATIONS[word] ?? word)
    .join(' ');
}

/**
 * Phrases to search the name field with: the name as written, folded, and
 * folded with the short forms, since the index spells "St. George" short and
 * "Saint Paul" long.
 */
export function townNamePhrases(name: string): string[] {
  const folded = foldTownName(name);
  const short = folded
    .split(' ')
    .map((word) => LONG_TO_SHORT[word] ?? word)
    .join(' ');
  return [...new Set([name.trim(), folded, short])].filter(Boolean);
}

const townOf = (pin: PinInput) => pin.city?.trim() || null;
const zipOf = (pin: PinInput) => (pin.zip ? `zip:${pin.zip}` : null);

/** The search for every place a pin's town name could be; null when no pin names a town. */
export function buildPinCheckTownRequest(
  pins: readonly PinInput[],
): SearchRequest | null {
  const named = pins.filter((pin) => townOf(pin));
  if (named.length === 0) return null;
  const names = [...new Set(named.map((pin) => townOf(pin)!))];
  const phrases = [...new Set(names.flatMap(townNamePhrases))];
  return {
    index: REGIONS_INDEX,
    size: PIN_CHECK_TOWN_SIZE,
    track_total_hits: false,
    _source: ['id', 'name', 'state', 'aliases'],
    query: {
      bool: {
        filter: [
          { term: { type: 'place' } },
          {
            terms: {
              state: [...new Set(named.map((pin) => pin.state))].sort(),
            },
          },
        ],
        should: [
          ...phrases.map((name) => ({ match_phrase: { name } })),
          { terms: { aliases: names } },
        ],
        minimum_should_match: 1,
      },
    },
  };
}

/**
 * One search answering every pin: which named towns are within reach, which
 * ZIPs exist, and which ZIPs are within reach. Null when no pin has a town or a
 * ZIP to check.
 */
export function buildPinCheckNearRequest(
  pins: readonly PinInput[],
  towns: ReadonlyMap<string, readonly string[]>,
  distances: PinCheckDistances,
): SearchRequest | null {
  const should: object[] = [];
  let size = 0;
  pins.forEach((pin, i) => {
    const point = { lat: pin.lat, lon: pin.lng };
    const ids = towns.get(pin.key) ?? [];
    if (ids.length > 0) {
      should.push({
        bool: {
          _name: `t${i}`,
          filter: [
            { terms: { id: [...ids] } },
            {
              geo_distance: {
                distance: `${distances.townWithinM}m`,
                [REGION_GEOMETRY_PATH]: point,
              },
            },
          ],
        },
      });
      size += ids.length;
    }
    const zip = zipOf(pin);
    if (zip) {
      should.push({
        bool: { _name: `zk${i}`, filter: [{ term: { id: zip } }] },
      });
      should.push({
        bool: {
          _name: `z${i}`,
          filter: [
            { term: { id: zip } },
            {
              geo_distance: {
                distance: `${distances.zipWithinM}m`,
                [REGION_GEOMETRY_PATH]: point,
              },
            },
          ],
        },
      });
      size += 1;
    }
  });
  if (should.length === 0) return null;
  return {
    index: REGIONS_INDEX,
    size,
    track_total_hits: false,
    _source: ['id'],
    query: { bool: { should, minimum_should_match: 1 } },
  };
}

export const readPinCheck = {
  /** Each pin's town ids: every place in its state whose name or alias folds to the pin's town. */
  towns(
    pins: readonly PinInput[],
    hits: readonly TownSource[],
  ): Map<string, string[]> {
    const byStateAndName = new Map<string, string[]>();
    for (const hit of hits) {
      if (!hit.id || !hit.state) continue;
      const names = [hit.name, ...(hit.aliases ?? [])].filter(
        (name): name is string => typeof name === 'string',
      );
      for (const folded of new Set(names.map(foldTownName))) {
        const key = `${hit.state}|${folded}`;
        const ids = byStateAndName.get(key) ?? [];
        if (!ids.includes(hit.id)) ids.push(hit.id);
        byStateAndName.set(key, ids);
      }
    }
    return new Map(
      pins.map((pin) => {
        const town = townOf(pin);
        const ids = town
          ? (byStateAndName.get(`${pin.state}|${foldTownName(town)}`) ?? [])
          : [];
        return [pin.key, [...ids].sort()];
      }),
    );
  },

  /** Per-pin answers from the clause names each hit matched. */
  results(
    pins: readonly PinInput[],
    towns: ReadonlyMap<string, readonly string[]>,
    hits: readonly NearHit[],
  ): PinCheckResult[] {
    const matched = new Set(hits.flatMap((hit) => hit.matched));
    return pins.map((pin, i) => {
      const ids = [...(towns.get(pin.key) ?? [])];
      const zip = zipOf(pin);
      const found = zip !== null && matched.has(`zk${i}`);
      return {
        key: pin.key,
        town: { ids, within: ids.length > 0 ? matched.has(`t${i}`) : null },
        zip: { id: zip, found, within: found ? matched.has(`z${i}`) : null },
      };
    });
  },
};
