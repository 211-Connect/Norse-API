import {
  PIN_CHECK_TOWN_SIZE,
  buildPinCheckNearRequest,
  buildPinCheckTownRequest,
  foldTownName,
  readPinCheck,
  townNamePhrases,
} from './pin-check';

describe('foldTownName', () => {
  it.each([
    ['St. George', 'saint george'],
    ['St George', 'saint george'],
    ['Saint George', 'saint george'],
    ['Mt. Vernon', 'mount vernon'],
    ['Ft Collins', 'fort collins'],
    ['Coeur d’Alene', 'coeur dalene'],
    ['Española', 'espanola'],
    ['Winston-Salem', 'winston salem'],
    ['  Salt   Lake City ', 'salt lake city'],
  ])('%s → %s', (name, folded) => {
    expect(foldTownName(name)).toBe(folded);
  });
});

describe('townNamePhrases', () => {
  it('sends the name as written and with Saint, Mount and Fort spelled both ways', () => {
    expect(townNamePhrases('St. George').sort()).toEqual(
      ['St. George', 'saint george', 'st george'].sort(),
    );
    expect(townNamePhrases('Manila')).toEqual(['Manila', 'manila']);
  });
});

const PINS = [
  {
    key: 'a',
    lat: 40.36,
    lng: -111.74,
    city: 'Manila',
    state: 'UT',
    zip: '84046',
  },
  {
    key: 'b',
    lat: 37.1,
    lng: -113.58,
    city: 'St George',
    state: 'UT',
    zip: '84770',
  },
  { key: 'c', lat: 47.6, lng: -122.3, state: 'WA' },
];

describe('buildPinCheckTownRequest', () => {
  it('asks for places in the pins’ states by name phrase or alias, ids and names only', () => {
    const req = buildPinCheckTownRequest(PINS)!;
    expect(req.index).toBe('regions');
    expect(req.size).toBe(PIN_CHECK_TOWN_SIZE);
    expect(req._source).toEqual(['id', 'name', 'state', 'aliases']);
    expect(req.query).toEqual({
      bool: {
        filter: [{ term: { type: 'place' } }, { terms: { state: ['UT'] } }],
        should: expect.arrayContaining([
          { match_phrase: { name: 'Manila' } },
          { match_phrase: { name: 'saint george' } },
          { match_phrase: { name: 'st george' } },
          {
            terms: { aliases: expect.arrayContaining(['Manila', 'St George']) },
          },
        ]),
        minimum_should_match: 1,
      },
    });
  });

  it('is null when no pin names a town', () => {
    expect(buildPinCheckTownRequest([PINS[2]])).toBeNull();
  });
});

describe('buildPinCheckNearRequest', () => {
  const towns = new Map([
    ['a', ['place:4947620']],
    ['b', ['place:4965330', 'place:4900000']],
  ]);

  it('names one clause per pin for the town within reach, the ZIP, and the ZIP within reach', () => {
    const req = buildPinCheckNearRequest(PINS, towns, {
      townWithinM: 10000,
      zipWithinM: 1000,
    })!;
    expect(req.index).toBe('regions');
    expect(req._source).toEqual(['id']);
    const should = req.query!.bool!.should as object[];
    expect(should).toContainEqual({
      bool: {
        _name: 't0',
        filter: [
          { terms: { id: ['place:4947620'] } },
          {
            geo_distance: {
              distance: '10000m',
              geometry: { lat: 40.36, lon: -111.74 },
            },
          },
        ],
      },
    });
    expect(should).toContainEqual({
      bool: { _name: 'zk0', filter: [{ term: { id: 'zip:84046' } }] },
    });
    expect(should).toContainEqual({
      bool: {
        _name: 'z0',
        filter: [
          { term: { id: 'zip:84046' } },
          {
            geo_distance: {
              distance: '1000m',
              geometry: { lat: 40.36, lon: -111.74 },
            },
          },
        ],
      },
    });
    // Pin c has no town and no ZIP: no clause names it.
    expect(JSON.stringify(should)).not.toMatch(/"(t|zk|z)2"/);
    expect(req.size).toBeGreaterThanOrEqual(3 + 2);
  });

  it('is null when no pin has a town or a ZIP to check', () => {
    expect(
      buildPinCheckNearRequest([PINS[2]], new Map(), {
        townWithinM: 10000,
        zipWithinM: 1000,
      }),
    ).toBeNull();
  });
});

describe('readPinCheck', () => {
  const townHits = [
    {
      id: 'place:4947620',
      name: 'Manila',
      state: 'UT',
      aliases: ['Manila town'],
    },
    {
      id: 'place:4965330',
      name: 'St. George',
      state: 'UT',
      aliases: ['St. George city'],
    },
    { id: 'place:1111111', name: 'North Manila', state: 'UT', aliases: [] },
    { id: 'place:2222222', name: 'Manila', state: 'AR', aliases: [] },
  ];

  it('matches every town of the pin’s name in its state, not a phrase match or another state', () => {
    const towns = readPinCheck.towns(PINS, townHits);
    expect(towns.get('a')).toEqual(['place:4947620']);
    expect(towns.get('b')).toEqual(['place:4965330']);
    expect(towns.get('c')).toEqual([]);
  });

  it('turns matched clause names into per-pin answers', () => {
    const towns = new Map([
      ['a', ['place:4947620']],
      ['b', ['place:4965330']],
      ['c', []],
    ]);
    const results = readPinCheck.results(PINS, towns, [
      { id: 'zip:84046', matched: ['zk0'] },
      { id: 'place:4965330', matched: ['t1'] },
      { id: 'zip:84770', matched: ['zk1', 'z1'] },
    ]);
    expect(results).toEqual([
      {
        key: 'a',
        town: { ids: ['place:4947620'], within: false },
        zip: { id: 'zip:84046', found: true, within: false },
      },
      {
        key: 'b',
        town: { ids: ['place:4965330'], within: true },
        zip: { id: 'zip:84770', found: true, within: true },
      },
      {
        key: 'c',
        town: { ids: [], within: null },
        zip: { id: null, found: false, within: null },
      },
    ]);
  });

  it('reports a ZIP the index does not have as not found, with no answer for within', () => {
    const results = readPinCheck.results([PINS[0]], new Map([['a', []]]), []);
    expect(results[0].zip).toEqual({
      id: 'zip:84046',
      found: false,
      within: null,
    });
    expect(results[0].town).toEqual({ ids: [], within: null });
  });
});
