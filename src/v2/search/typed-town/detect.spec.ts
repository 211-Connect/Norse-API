import type { RegionSummaryDto } from 'src/region/internal';
import {
  Candidate,
  confirmedPlaces,
  foldName,
  isStreet,
  NameEvidence,
  nameEvidence,
  possiblePlaces,
  queryWords,
  resolveTown,
  shareBound,
  shareKind,
  toCandidate,
  townSlices,
  TownResolution,
  wordsFromHouseNumber,
  withoutTownText,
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

const county = (
  fips: string,
  name: string,
  state = 'WA',
  aliases: string[] = [],
): Candidate =>
  toCandidate(
    {
      id: `county:${fips}`,
      type: 'county',
      name: `${name} County, ${state}`,
      state,
    } as RegionSummaryDto,
    [`${name} County, ${state}`, ...aliases],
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
  place('5372035', 'Union', 'WA', ['Union CDP']),
  place('5300001', 'Pacific', 'WA', ['Pacific city']),
  place('5300002', 'Home', 'WA', ['Home CDP']),
  place('5300005', 'Concrete', 'WA', ['Concrete town']),
  place('5300006', 'Cougar', 'WA', ['Cougar CDP']),
  place('5300004', 'Saint Helens', 'WA'),
  place('5321135', 'Electric City', 'WA', ['Electric City city']),
  county('53063', 'Spokane', 'WA', ['Spokane']),
  county('53077', 'Yakima'),
  zip('98901'),
];

const COUNTS: Record<string, [number, number]> = {
  spokane: [900, 100],
  yakima: [700, 50],
  'port angeles': [300, 20],
  forks: [100, 10],
  concrete: [15, 2],
  cougar: [0, 3],
  home: [1, 1839],
  pacific: [20, 1500],
  union: [2, 898],
  'st helens': [60, 5],
  'electric city': [30, 2],
};

const evidenceOf = (slice: string): NameEvidence => {
  const [city, text] = COUNTS[slice] ?? [0, 5000];
  return { kind: shareKind(city, text), cityDocs: city };
};

const resolve = (
  text: string,
  candidates = CANDIDATES,
  evidence: (slice: string) => NameEvidence = evidenceOf,
): TownResolution => resolveTown(queryWords(text), candidates, evidence);

const applied = (text: string): string | undefined => {
  const out = resolve(text);
  return out.kind === 'apply' ? out.region.id : undefined;
};

describe('shareBound and shareKind', () => {
  it('bounds the share with the Wilson interval', () => {
    expect(shareBound(0, 0, 'upper')).toBe(1);
    expect(shareBound(0, 0, 'lower')).toBe(0);
    expect(shareBound(50, 100, 'lower')).toBeLessThan(0.5);
    expect(shareBound(50, 100, 'upper')).toBeGreaterThan(0.5);
  });

  it.each([
    [0, 1840, 'common'],
    [1, 1840, 'common'],
    [47, 953, 'unsure'],
    [20, 1500, 'common'],
    [15, 17, 'town'],
    [1, 5, 'unsure'],
    [0, 0, 'unsure'],
    [500, 200, 'town'],
  ])('city %d of text %d is %s', (city, text, kind) => {
    expect(shareKind(city, text)).toBe(kind);
  });
});

describe('nameEvidence', () => {
  const cities = new Map([['spokane', 40]]);

  it('is unsure without word counts', () => {
    expect(nameEvidence('spokane', cities, null)).toEqual({
      kind: 'unsure',
      cityDocs: 40,
    });
  });

  it('is common when a word has no count', () => {
    expect(nameEvidence('in union', new Map(), { union: 500 })).toEqual({
      kind: 'common',
      cityDocs: 0,
    });
  });

  it.each([
    ['NaN text', new Map(), { spokane: NaN }],
    ['negative text', new Map(), { spokane: -3 }],
    ['infinite city', new Map([['spokane', Infinity]]), { spokane: 20 }],
  ])('is unsure on %s', (_label, cityMap, docs) => {
    expect(nameEvidence('spokane', cityMap, docs)).toEqual({
      kind: 'unsure',
      cityDocs: 0,
    });
  });

  it('uses the lowest word count of a multi-word slice', () => {
    const docs = { five: 900, corners: 10 };
    expect(
      nameEvidence('five corners', new Map([['five corners', 9]]), docs),
    ).toEqual({ kind: 'town', cityDocs: 9 });
  });

  it('judges the city share against the text count', () => {
    expect(nameEvidence('spokane', cities, { spokane: 20 })).toEqual({
      kind: 'town',
      cityDocs: 40,
    });
    expect(nameEvidence('spokane', new Map(), { spokane: 2000 })).toEqual({
      kind: 'common',
      cityDocs: 0,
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
    expect(c.primary).toBe('union');
    const k = toCandidate(
      {
        id: 'county:53063',
        type: 'county',
        name: 'Spokane County, WA',
        state: 'WA',
      },
      ['Spokane County, WA'],
    );
    expect(k.names).toEqual(['spokane', 'spokane county']);
    expect(k.primary).toBe('spokane county');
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
    expect(c.primary).toBe('electric city');
  });

  it('names a ZIP by its digits', () => {
    const c = zip('98901');
    expect(c.names).toEqual(['98901']);
    expect(c.primary).toBe('98901');
  });
});

describe('resolveTown', () => {
  it.each([
    'work from home',
    'pacific transit',
    'help paying electric bill',
    'hope',
    'food bank in union',
  ])('%s has no town', (text) => {
    expect(resolve(text)).toEqual({ kind: 'none' });
  });

  it('applies a town by its own name over a county alias', () => {
    expect(applied('food bank spokane')).toBe('place:5367000');
  });

  it('applies a town in any position', () => {
    expect(applied('housing yakima')).toBe('place:5380010');
    expect(applied('yakima housing')).toBe('place:5380010');
  });

  it('applies a town whose city share is sure', () => {
    expect(applied('concrete')).toBe('place:5300005');
  });

  it('applies a multi-word town written with saint or st', () => {
    expect(applied('food near saint helens')).toBe('place:5300004');
    expect(applied('st. helens food')).toBe('place:5300004');
  });

  it('applies the county named by its full own name, whatever the evidence', () => {
    const out = resolve('spokane county food bank', CANDIDATES, () => ({
      kind: 'common',
      cityDocs: 0,
    }));
    expect(out).toMatchObject({
      kind: 'apply',
      region: { id: 'county:53063' },
      matched_text: 'spokane county',
    });
  });

  it('applies a ZIP', () => {
    expect(resolve('98901 food')).toMatchObject({
      kind: 'apply',
      region: { id: 'zip:98901' },
      matched_text: '98901',
    });
  });

  it('offers a town with no service in it', () => {
    expect(resolve('cougar cab')).toMatchObject({
      kind: 'offer',
      reason: 'weak_match',
      options: [{ region: { id: 'place:5300006' }, matched_text: 'cougar' }],
    });
  });

  it('offers a town whose city share is unsure', () => {
    const out = resolve('food yakima', CANDIDATES, () => ({
      kind: shareKind(1, 5),
      cityDocs: 1,
    }));
    expect(out).toMatchObject({ kind: 'offer', reason: 'weak_match' });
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

  it('offers both places when one name is in two states', () => {
    const twins = [
      place('5301605', 'Auburn', 'WA'),
      place('0103076', 'Auburn', 'AL'),
    ];
    const out = resolve('auburn', twins, () => ({
      kind: 'town',
      cityDocs: 3,
    }));
    expect(out).toMatchObject({ kind: 'offer', reason: 'several_places' });
  });

  it('finds nothing without candidates or words', () => {
    expect(resolve('food bank spokane', [])).toEqual({ kind: 'none' });
    expect(resolve('')).toEqual({ kind: 'none' });
  });
});

const CITY_DOCS = new Map(
  Object.entries(COUNTS).map(([name, [city]]) => [name, city]),
);

const possible = (text: string) =>
  possiblePlaces(queryWords(text), CANDIDATES, CITY_DOCS).map(
    (p) => p.matched_text,
  );

const confirmed = (
  text: string,
  evidence: (slice: string) => NameEvidence = evidenceOf,
) =>
  confirmedPlaces(
    queryWords(text),
    CANDIDATES,
    evidence,
    possiblePlaces(queryWords(text), CANDIDATES, CITY_DOCS),
  );

const uncounted = (slice: string) => nameEvidence(slice, CITY_DOCS, null);

const sureName = (matched_text: string) => ({
  matched_text,
  state: 'WA',
  sure: true,
});

describe('possiblePlaces', () => {
  it('names every place with a service, a common word too', () => {
    expect(possible('he hits me at home in yakima')).toEqual([
      'home',
      'yakima',
    ]);
    expect(possiblePlaces(['home'], CANDIDATES, CITY_DOCS)).toEqual([
      sureName('home'),
    ]);
  });

  it('leaves out a town with no service and keeps a ZIP', () => {
    expect(possible('cougar cab 98901')).toEqual(['98901']);
  });
});

describe('confirmedPlaces', () => {
  it('leaves a common word beside a real town', () => {
    expect(confirmed('he hits me at home in yakima')).toEqual([
      sureName('yakima'),
    ]);
  });

  it('gives both of two sure towns, by start', () => {
    expect(confirmed('port angeles to forks')).toEqual([
      sureName('port angeles'),
      sureName('forks'),
    ]);
  });

  it('gives only the sure one of a sure and a doubtful name', () => {
    expect(confirmed('cougar in yakima')).toEqual([sureName('yakima')]);
  });

  it('gives none of two doubtful names', () => {
    expect(confirmed('yakima home', uncounted)).toEqual([]);
  });

  it('keeps a doubtful name beside a common word that is a town', () => {
    const doubtful = (slice: string) =>
      slice === 'yakima' ? uncounted(slice) : evidenceOf(slice);
    expect(confirmed('yakima at home', doubtful)).toEqual([]);
  });

  it('gives a doubtful name that is alone, as not sure', () => {
    expect(confirmed('yakima', uncounted)).toEqual([
      { matched_text: 'yakima', state: 'WA', sure: false },
    ]);
  });

  it('gives no doubtful name without a service', () => {
    expect(confirmed('cougar')).toEqual([]);
  });

  it('is sure of a ZIP without word counts', () => {
    expect(confirmed('98901', uncounted)).toEqual([sureName('98901')]);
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
    resolveTown(queryWords(text), candidates, () => ({
      kind: 'town',
      cityDocs: 1,
    }));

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

describe('withoutTownText', () => {
  it.each([
    ['food pantry in auburn', 'auburn', 'food pantry in'],
    ['Auburn, food pantry', 'auburn', 'food pantry'],
    ['food bank Spokane Valley?', 'spokane valley', 'food bank'],
    ['clinic st. john', 'st john', 'clinic'],
    ['auburn/syracuse bus', 'auburn', 'syracuse bus'],
    ['Niño care Auburn', 'auburn', 'Niño care'],
    ['auburn', 'auburn', ''],
    ['auburndale food', 'auburn', 'auburndale food'],
    ['food in auburn, dv help', 'auburn', 'food in, dv help'],
    ['food in Auburn. dv help', 'auburn', 'food in. dv help'],
    ['food, auburn, dv help', 'auburn', 'food,, dv help'],
    ['help auburn\u{1F198}', 'auburn', 'help \u{1F198}'],
  ])('%s without %s', (text, town, left) => {
    expect(withoutTownText(text, town)).toBe(left);
  });
});

describe('withoutTownText with the Region state', () => {
  it.each([
    ['food pantry auburn wa', 'food pantry'],
    ['Auburn, WA food pantry', 'food pantry'],
    ['Auburn, WA', ''],
    ['food Auburn, WA; dv help', 'food; dv help'],
    ['food Auburn, WA dv help', 'food, dv help'],
    ['wa food in auburn', 'wa food in'],
  ])('drops the state code that follows the town in %p', (text, rest) => {
    expect(withoutTownText(text, 'auburn', 'WA')).toBe(rest);
  });
});

describe('withoutTownText lead words', () => {
  const isLead = (word: string) => ['in', 'near'].includes(word);

  it('keeps the lead words by default', () => {
    expect(withoutTownText('food in tacoma', 'tacoma')).toBe('food in');
  });

  it('drops the lead word just before the town', () => {
    expect(withoutTownText('food in tacoma', 'tacoma', 'WA', isLead)).toBe(
      'food',
    );
    expect(withoutTownText('tacoma food', 'tacoma', 'WA', isLead)).toBe('food');
  });

  it('drops one lead word, not a run of them', () => {
    expect(
      withoutTownText('i want to kill myself in tacoma', 'tacoma', 'WA', (w) =>
        ['in', 'myself'].includes(w),
      ),
    ).toBe('i want to kill myself');
  });

  it('drops only the words that touch the town', () => {
    expect(
      withoutTownText('in need of food in tacoma wa', 'tacoma', 'WA', isLead),
    ).toBe('in need of food');
  });
});

describe('wordsFromHouseNumber', () => {
  it.each([
    ['food 400 Broad St Seattle WA', 'seattle', ['400', 'broad', 'st']],
    ['400 Broad St, Seattle, WA', 'seattle', ['400', 'broad', 'st']],
    ['200 S 3rd St Yakima', 'yakima', ['200', 's', '3rd', 'st']],
    ['12 Yakima Ave Yakima', 'yakima', ['12', 'yakima', 'ave']],
    [
      '3 kids need food 400 Broad St Port Angeles',
      'port angeles',
      ['400', 'broad', 'st'],
    ],
  ])('%s', (text, town, expected) => {
    expect(wordsFromHouseNumber(queryWords(text), town)).toEqual(expected);
  });

  it.each([
    ['food in Seattle', 'seattle'],
    ['food 98109 Seattle', 'seattle'],
    ['Seattle food 400 Broad St', 'seattle'],
    ['food 98109', '98109'],
  ])('%s has none', (text, town) => {
    expect(wordsFromHouseNumber(queryWords(text), town)).toEqual([]);
  });
});

describe('isStreet', () => {
  const counts = new Map([
    ['broad', { address: 2601, text: 3695 }],
    ['st', { address: 30806, text: 19501 }],
    ['ave', { address: 18717, text: 685 }],
    ['drive', { address: 42543, text: 3414 }],
    ['food', { address: 5, text: 71941 }],
    ['kids', { address: 5, text: 4807 }],
    ['housing', { address: 21, text: 46852 }],
    ['bedroom', { address: 0, text: 2553 }],
    ['place', { address: 5376, text: 14172 }],
    ['ruths', { address: 0, text: 0 }],
  ]);

  it.each([['400 broad st'], ['12 ruths ave'], ['9 drive']])(
    '%s is a street',
    (text) => {
      expect(isStreet(text.split(' '), counts)).toBe(true);
    },
  );

  it.each([
    ['8 housing'],
    ['3 kids'],
    ['2 bedroom place'],
    ['2 food drive'],
    ['400 broad'],
    ['12 ruths'],
    ['7 unread'],
  ])('%s is no street', (text) => {
    expect(isStreet(text.split(' '), counts)).toBe(false);
  });
});
