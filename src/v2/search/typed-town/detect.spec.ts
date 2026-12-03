import type { RegionSummaryDto } from 'src/region/internal';
import {
  Candidate,
  COMMON_CITY_SHARE_MAX,
  COMMON_MIN_TEXT_DOCS,
  foldName,
  isCommonName,
  queryWords,
  resolveTown,
  toCandidate,
  townInOrg,
  townSlices,
  TownResolution,
} from './detect';

const place = (
  geoid: string,
  name: string,
  state = 'WA',
  aliases: string[] = [],
): Candidate =>
  toCandidate(
    {
      id: `place:${geoid}`,
      type: 'place',
      name,
      state,
      centroid: { lat: 47, lng: -120 },
    } as RegionSummaryDto,
    [name, ...aliases],
  );

const county = (fips: string, name: string, state = 'WA'): Candidate =>
  toCandidate(
    {
      id: `county:${fips}`,
      type: 'county',
      name: `${name} County, ${state}`,
      state,
    } as RegionSummaryDto,
    [`${name} County, ${state}`],
  );

const zip = (code: string): Candidate =>
  toCandidate({ id: `zip:${code}`, type: 'zip', name: code, state: 'WA' }, [
    code,
  ]);

const CANDIDATES: Candidate[] = [
  place('5367000', 'Spokane', 'WA', ['Spokane city']),
  place('5380010', 'Yakima', 'WA', ['Yakima city']),
  place('5301920', 'Port Angeles', 'WA', ['Port Angeles city']),
  place('5325160', 'Forks', 'WA', ['Forks city']),
  place('5330220', 'Grandview', 'WA', ['Grandview city']),
  place('5372035', 'Union', 'WA', ['Union CDP']),
  place('5370000', 'Tacoma', 'WA', ['Tacoma city']),
  place('5363000', 'Seattle', 'WA', ['Seattle city']),
  place('5301605', 'Auburn', 'WA', ['Auburn city']),
  place('0103076', 'Auburn', 'AL', ['Auburn city']),
  place('5300001', 'Pacific', 'WA', ['Pacific city']),
  place('5300002', 'Home', 'WA', ['Home CDP']),
  place('5300003', 'Coeur d’Alene', 'WA'),
  place('5300004', 'Saint Helens', 'WA'),
  place('5321135', 'Electric City', 'WA', ['Electric City city']),
  county('53063', 'Spokane'),
  county('53077', 'Yakima'),
  county('53049', 'Pacific'),
  zip('98901'),
];

const COMMON = new Set(['home', 'union', 'pacific']);
const isCommon = (slice: string) => COMMON.has(slice);

const resolve = (text: string, candidates = CANDIDATES): TownResolution =>
  resolveTown(queryWords(text), candidates, isCommon);

const applied = (text: string): string | undefined => {
  const out = resolve(text);
  return out.kind === 'apply' ? out.region.id : undefined;
};

describe('townInOrg', () => {
  it('is true when an org name holds the text as whole words', () => {
    expect(townInOrg('spokane', ['Spokane Transit Authority'])).toBe(true);
    expect(townInOrg('port angeles', ['City of Port Angeles'])).toBe(true);
  });

  it('is false for part of a word, another name or no names', () => {
    expect(townInOrg('spokane', ['Spokanew Services'])).toBe(false);
    expect(townInOrg('spokane', ['Catholic Charities'])).toBe(false);
    expect(townInOrg('spokane', [])).toBe(false);
  });
});

describe('isCommonName', () => {
  const none = new Map<string, number>();

  it('is false without word counts', () => {
    expect(isCommonName('union', none, null)).toBe(false);
  });

  it('is true for a word that is not a content word', () => {
    expect(isCommonName('in union', none, { union: 500 })).toBe(true);
  });

  it('is false below the minimum document count', () => {
    const docs = { union: COMMON_MIN_TEXT_DOCS - 1 };
    expect(isCommonName('union', none, docs)).toBe(false);
  });

  it('is true when few of the documents hold the name as a city', () => {
    const city = new Map([['union', 1]]);
    expect(isCommonName('union', city, { union: 500 })).toBe(true);
    expect(isCommonName('union', none, { union: COMMON_MIN_TEXT_DOCS })).toBe(
      true,
    );
  });

  it('is false when the city share reaches the maximum', () => {
    const text = 100;
    const city = Math.ceil(
      (text * COMMON_CITY_SHARE_MAX) / (1 - COMMON_CITY_SHARE_MAX),
    );
    expect(
      isCommonName('union', new Map([['union', city]]), { union: text }),
    ).toBe(false);
  });

  it('uses the rarest word of a multi-word slice', () => {
    const docs = { five: 900, corners: 10 };
    expect(isCommonName('five corners', none, docs)).toBe(false);
  });
});

describe('town with real counts', () => {
  const counts = (
    cityDocs: [string, number][],
    wordDocs: Record<string, number>,
  ) =>
    resolveTown(queryWords('spokane jobs'), CANDIDATES, (slice) =>
      isCommonName(slice, new Map(cityDocs), wordDocs),
    );

  it('applies a town that is mostly a city in the documents', () => {
    expect(
      counts([['spokane', 900]], { spokane: 500, jobs: 800 }),
    ).toMatchObject({
      kind: 'apply',
      region: { id: 'place:5367000' },
    });
  });

  it('finds no town when the word is mostly plain text', () => {
    expect(counts([['spokane', 1]], { spokane: 500, jobs: 800 })).toEqual({
      kind: 'none',
    });
  });
});

describe('foldName', () => {
  it('drops accents, case, apostrophes and punctuation, and writes saint as st', () => {
    expect(foldName('  Coeur d’Alene ')).toBe('coeur dalene');
    expect(foldName('Saint  Helens')).toBe('st helens');
    expect(foldName('St. Helens')).toBe('st helens');
    expect(foldName('Cañon')).toBe('canon');
  });
});

describe('queryWords', () => {
  it('folds the text into letter and digit words', () => {
    expect(queryWords('Food bank, Spokane WA!')).toEqual([
      'food',
      'bank',
      'spokane',
      'wa',
    ]);
  });

  it('keeps at most 40 words', () => {
    const words = queryWords(Array.from({ length: 60 }, () => 'a').join(' '));
    expect(words).toHaveLength(40);
  });
});

describe('townSlices', () => {
  it('lists the distinct 1 to 3 word slices and the 5-digit tokens apart', () => {
    const { names, zips } = townSlices(['food', 'bank', 'spokane', '98901']);
    expect(names).toContain('food');
    expect(names).toContain('food bank');
    expect(names).toContain('food bank spokane');
    expect(names).toContain('bank spokane 98901');
    expect(names).not.toContain('food bank spokane 98901');
    expect(zips).toEqual(['98901']);
  });

  it('lists a repeated slice once', () => {
    const { names } = townSlices(['a', 'b', 'a', 'b']);
    expect(names.filter((n) => n === 'a b')).toHaveLength(1);
  });
});

describe('toCandidate', () => {
  it('folds the name and aliases and drops the census suffix and the state code', () => {
    const c = toCandidate(
      { id: 'place:1', type: 'place', name: 'Union', state: 'WA' },
      ['Union', 'Union CDP', 'Prosser city', 'Foo town', 'Bar village'],
    );
    expect(c.names).toEqual(['union', 'prosser', 'foo', 'bar']);
    const k = toCandidate(
      {
        id: 'county:53063',
        type: 'county',
        name: 'Spokane County, WA',
        state: 'WA',
      },
      ['Spokane County, WA'],
    );
    expect(k.names).toEqual(['spokane']);
  });

  it('keeps a suffix word that is part of the place name', () => {
    const c = toCandidate(
      {
        id: 'place:5321135',
        type: 'place',
        name: 'Electric City',
        state: 'WA',
      },
      ['Electric City', 'Electric City city'],
    );
    expect(c.names).toEqual(['electric city']);
  });
});

describe('resolveTown', () => {
  it.each([
    'work from home',
    'union jobs',
    'pacific transit',
    'stay at home jobs for moms',
    'in home cna jobs',
    'at home jobs near me',
    'help paying electric bill',
    'tenants union washington state',
    'work from home washington state',
  ])('%s has no town', (text) => {
    expect(resolve(text)).toEqual({ kind: 'none' });
  });

  it('applies the town at the end of the query', () => {
    expect(applied('food bank spokane')).toBe('place:5367000');
  });

  it('applies the town after a cue word and a trailing state word', () => {
    expect(applied('rentas en yakima wa')).toBe('place:5380010');
  });

  it('applies a first-position town before near me', () => {
    expect(applied('grandview jobs near me')).toBe('place:5330220');
  });

  it('applies a town before an organization word', () => {
    expect(applied('tacoma rescue mission')).toBe('place:5370000');
    expect(applied('seattle housing authority')).toBe('place:5363000');
  });

  it('offers a town before near me, which is not a query edge', () => {
    expect(resolve('food bank spokane near me')).toMatchObject({
      kind: 'offer',
      reason: 'weak_match',
    });
  });

  it('applies the town in a Spanish query with a state', () => {
    expect(applied('trabajos en grandview wa')).toBe('place:5330220');
  });

  it('applies the county for a town name followed by county', () => {
    const out = resolve('spokane county food bank');
    expect(out).toMatchObject({
      kind: 'apply',
      region: { id: 'county:53063' },
      matched_text: 'spokane county',
    });
  });

  it('applies a ZIP', () => {
    const out = resolve('98901 food');
    expect(out).toMatchObject({
      kind: 'apply',
      region: { id: 'zip:98901' },
      matched_text: '98901',
    });
  });

  it('applies a multi-word town written with saint or st', () => {
    expect(applied('food near saint helens')).toBe('place:5300004');
    expect(applied('st. helens food')).toBe('place:5300004');
  });

  it('offers the places when two towns are named', () => {
    const out = resolve('port angeles to forks bus schedule');
    expect(out.kind).toBe('offer');
    if (out.kind !== 'offer') return;
    expect(out.reason).toBe('several_places');
    expect(out.options.map((o) => o.region.id).sort()).toEqual([
      'place:5301920',
      'place:5325160',
    ]);
  });

  it('offers a weak match for a common word with a cue word', () => {
    const out = resolve('food bank in union');
    expect(out).toMatchObject({
      kind: 'offer',
      reason: 'weak_match',
      options: [{ region: { id: 'place:5372035' }, matched_text: 'union' }],
    });
  });

  it('offers both places when one name is in two states', () => {
    const out = resolve('auburn');
    expect(out.kind).toBe('offer');
    if (out.kind !== 'offer') return;
    expect(out.reason).toBe('several_places');
    expect(out.options).toHaveLength(2);
  });

  it('keeps a middle town without a cue weak', () => {
    const out = resolve('food spokane open late');
    expect(out).toMatchObject({ kind: 'offer', reason: 'weak_match' });
  });

  it('treats a pacific county query as the county, not the common-word place', () => {
    expect(applied('pacific county food bank')).toBe('county:53049');
  });

  it('finds nothing without candidates or words', () => {
    expect(resolve('food bank spokane', [])).toEqual({ kind: 'none' });
    expect(resolve('')).toEqual({ kind: 'none' });
  });
});

// Mirrors dagster-data-orchestration tests/test_census_places_normalization.py and tests/test_regions_seed_index.py. If those records change, change these and recheck toCandidate. Linked from architecture-docs INTEG-023.
describe('Dagster region records', () => {
  const record = (
    id: string,
    type: RegionSummaryDto['type'],
    name: string,
    aliases: string[],
  ): Candidate =>
    toCandidate({ id, type, name, state: 'WA' } as RegionSummaryDto, [
      name,
      ...aliases,
    ]);
  const outcome = (text: string, candidates: Candidate[]) =>
    resolveTown(queryWords(text), candidates, () => false);

  it('reads a place as Dagster writes it', () => {
    const spokane = record('place:5367000', 'place', 'Spokane', [
      'Spokane city',
    ]);
    expect(spokane.names).toEqual(['spokane']);
    expect(outcome('food bank spokane', [spokane])).toMatchObject({
      kind: 'apply',
      region: { id: 'place:5367000' },
    });
  });

  it('reads a county and ignores a boundary-cache key alias', () => {
    const cacheKey = 'scope-county:us:wa:spokane:0.001:v2';
    const spokane = record('county:53063', 'county', 'Spokane County, WA', [
      cacheKey,
    ]);
    expect(spokane.names).toContain('spokane');
    expect(outcome('food bank spokane county', [spokane])).toMatchObject({
      kind: 'apply',
      region: { id: 'county:53063' },
    });
    expect(outcome('food bank us wa 0 001', [spokane])).toEqual({
      kind: 'none',
    });
  });

  it('reads a ZIP from its id', () => {
    expect(record('zip:98901', 'zip', '98901 — Yakima, WA', []).names).toEqual([
      '98901',
    ]);
  });

  it('needs the full name of a borough today', () => {
    const borough = record('place:5300003', 'place', 'Example borough', []);
    expect(outcome('food bank example', [borough])).toEqual({ kind: 'none' });
    expect(outcome('food bank example borough', [borough])).toMatchObject({
      kind: 'apply',
      region: { id: 'place:5300003' },
    });
  });
});
