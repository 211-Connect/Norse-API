import {
  BadGatewayException,
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { errors } from '@elastic/elasticsearch';
import { REGION_ID_PATTERN } from './region.constants';
import { RegionService } from './region.service';
import {
  EXACT_STATE_BOOST,
  NEAR_STATE_BOOST,
  STATE_PREFIX_BOOST,
  TYPE_BOOSTS,
} from './region.query';

const JACKSON = {
  id: 'county:29095',
  type: 'county',
  name: 'Jackson County, MO',
  state: 'MO',
  fips: '29095',
  zip: null,
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 0],
      ],
    ],
  },
  attribution: { text: 'County data © simplemaps.com, CC BY 4.0', url: 'u' },
};

const flat = (boost: number, filter: object) => ({
  constant_score: { filter, boost },
});
const TYPE_BOOST_CLAUSES = [
  flat(3, { term: { type: 'state' } }),
  flat(2, { term: { type: 'county' } }),
];
const stateClauses = (req: any) =>
  req.query.bool.must[0].bool?.should.slice(1) ?? [];

describe('RegionService', () => {
  const search = jest.fn();
  const mget = jest.fn();
  const elasticsearch = { search, mget } as unknown as ElasticsearchService;
  let service: RegionService;
  const lastRequest = () => search.mock.calls[search.mock.calls.length - 1][0];
  const hits = (...sources: object[]) => ({
    hits: { hits: sources.map((s) => ({ _source: s })) },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    service = new RegionService(elasticsearch);
    search.mockResolvedValue(hits());
  });

  describe('search: digits search ZIPs by prefix', () => {
    it.each(['6', '641', '64130'])('%s → zip prefix, zip order', async (q) => {
      await service.search({ q });
      const req = lastRequest();
      expect(req.index).toBe('regions');
      expect(req.query).toEqual({
        bool: {
          filter: [{ term: { type: 'zip' } }, { prefix: { zip: q } }],
        },
      });
      expect(req.sort).toEqual([{ zip: { order: 'asc' } }]);
      expect(JSON.stringify(req)).not.toMatch(/multi_match|_score/);
    });

    it('six digits is not a ZIP prefix; it searches names', async () => {
      await service.search({ q: '641301' });
      expect(lastRequest().query.bool.must[0].multi_match.query).toBe('641301');
    });

    it('answers digits with nothing when the types exclude zip, without calling ES', async () => {
      const result = await service.search({ q: '641', types: ['county'] });
      expect(result).toEqual({ items: [] });
      expect(search).not.toHaveBeenCalled();
    });

    it('still searches ZIPs when types include zip', async () => {
      await service.search({ q: '641', types: ['county', 'zip'] });
      expect(search).toHaveBeenCalledTimes(1);
    });
  });

  describe('search: text searches names', () => {
    it('uses bool_prefix over the search_as_you_type subfields, score then id', async () => {
      await service.search({ q: '  jackson mo ' });
      const req = lastRequest();
      expect(req.query.bool.must).toEqual([
        {
          multi_match: {
            query: 'jackson mo',
            type: 'bool_prefix',
            fields: ['name', 'name._2gram', 'name._3gram'],
            operator: 'and',
          },
        },
      ]);
      expect(req.query.bool.filter).toEqual([
        { terms: { type: ['state', 'county', 'zip'] } },
      ]);
      expect(req.query.bool.should).toEqual(TYPE_BOOST_CLAUSES);
      expect(req.sort).toEqual([
        { _score: { order: 'desc' } },
        { id: { order: 'asc' } },
      ]);
    });

    it('filters by the requested types', async () => {
      await service.search({ q: 'jack', types: ['state', 'county'] });
      expect(lastRequest().query.bool.filter).toEqual([
        { terms: { type: ['state', 'county'] } },
      ]);
    });

    it.each([
      ['MO', 'MO'],
      ['mo', 'MO'],
      ['Missouri', 'MO'],
      ['  new   york ', 'NY'],
      ['DC', 'DC'],
      ['district of columbia', 'DC'],
    ])('boosts the state itself for %j', async (q, code) => {
      await service.search({ q });
      const must = lastRequest().query.bool.must[0];
      expect(must.bool.minimum_should_match).toBe(1);
      expect(must.bool.should.slice(1)).toEqual([
        flat(EXACT_STATE_BOOST, { term: { id: `state:${code}` } }),
      ]);
      expect(must.bool.should[0].multi_match.query).toBe(q.trim());
    });

    it.each(['jackson mo', 'kansas city', 'york', 'm', 'ka'])(
      'does not boost a state for text that names none %j',
      async (q) => {
        await service.search({ q });
        expect(JSON.stringify(lastRequest())).not.toContain('state:');
      },
    );

    it('biases (does not filter) toward the given states', async () => {
      await service.search({ q: 'jack', states: ['MO', 'KS'] });
      const { bool } = lastRequest().query;
      expect(bool.should).toEqual([
        ...TYPE_BOOST_CLAUSES,
        flat(NEAR_STATE_BOOST, { terms: { state: ['MO', 'KS'] } }),
      ]);
      expect(JSON.stringify(bool.filter)).not.toContain('MO');
      expect(bool.minimum_should_match).toBeUndefined();
    });
  });

  describe('search: state name prefix', () => {
    it.each([
      ['kan', ['KS']],
      ['miss', ['MO', 'MS']],
      ['new', ['NH', 'NJ', 'NM', 'NY']],
      ['New Y', ['NY']],
      ['north', ['NC', 'ND']],
    ])('lifts the states whose name starts with %j', async (q, codes) => {
      await service.search({ q });
      expect(stateClauses(lastRequest())).toEqual([
        flat(STATE_PREFIX_BOOST, {
          terms: { id: codes.map((c) => `state:${c}`) },
        }),
      ]);
    });

    it('ranks a prefix below an exact code or name', () => {
      expect(STATE_PREFIX_BOOST).toBeLessThan(EXACT_STATE_BOOST);
    });

    it('does not repeat the exact state as a prefix match', async () => {
      await service.search({ q: 'missouri' });
      expect(stateClauses(lastRequest())).toEqual([
        flat(EXACT_STATE_BOOST, { term: { id: 'state:MO' } }),
      ]);
    });

    it.each([
      ['ok', 'OK'],
      ['ne', 'NE'],
      ['mi', 'MI'],
    ])(
      'applies only the exact-code rule to 2-character %j',
      async (q, code) => {
        await service.search({ q });
        expect(stateClauses(lastRequest())).toEqual([
          flat(EXACT_STATE_BOOST, { term: { id: `state:${code}` } }),
        ]);
      },
    );
  });

  describe('search: type order on close scores', () => {
    it('boosts state over county over zip', async () => {
      await service.search({ q: 'jack' });
      expect(lastRequest().query.bool.should).toEqual(TYPE_BOOST_CLAUSES);
      expect(TYPE_BOOSTS.zip).toBeUndefined();
    });

    it('puts Jackson County, MO above the Jackson, MO ZIP for "jackson mo"', () => {
      // Live name scores (regions_v1): zip:63755 8.50, county:29095 7.50.
      const zipName = 8.502409;
      const countyName = 7.5024095;
      const county = countyName + (TYPE_BOOSTS.county ?? 0);
      const zip = zipName + (TYPE_BOOSTS.zip ?? 0);
      expect(county).toBeGreaterThan(zip);
    });

    it('puts an in-state ZIP above an out-of-state county on an equal name match ("jack" + states=MO)', () => {
      // A one-word prefix scores 1.0 on every match, live.
      const inStateZip = 1 + (TYPE_BOOSTS.zip ?? 0) + NEAR_STATE_BOOST;
      const outOfStateCounty = 1 + (TYPE_BOOSTS.county ?? 0);
      expect(inStateZip).toBeGreaterThan(outOfStateCounty);
      expect(NEAR_STATE_BOOST).toBeLessThan(STATE_PREFIX_BOOST);
    });

    it('keeps type boosts well below a state match', () => {
      const largest = Math.max(...Object.values(TYPE_BOOSTS));
      expect(largest).toBeLessThan(STATE_PREFIX_BOOST);
    });
  });

  describe('search: response', () => {
    it('asks ES for summary fields only, never geometry', async () => {
      await service.search({ q: 'jack' });
      const summary = ['id', 'type', 'name', 'state', 'centroid'];
      expect(lastRequest()._source).toEqual(summary);
      await service.search({ q: '641' });
      expect(lastRequest()._source).toEqual(summary);
    });

    it('maps hits to {id, type, name, state} only', async () => {
      search.mockResolvedValue(hits(JACKSON));
      const result = await service.search({ q: 'jack' });
      expect(result).toEqual({
        items: [
          {
            id: 'county:29095',
            type: 'county',
            name: 'Jackson County, MO',
            state: 'MO',
          },
        ],
      });
    });

    it("returns a Region's centroid as {lat, lng}, to bias an address search (ISS-1875)", async () => {
      search.mockResolvedValue(
        hits({ ...JACKSON, centroid: [-94.3462, 39.0086] }),
      );
      const [item] = (await service.search({ q: 'jack' })).items;
      expect(item?.centroid).toEqual({ lat: 39.0086, lng: -94.3462 });
    });

    it('leaves the centroid out when the Region has none', async () => {
      search.mockResolvedValue(hits(JACKSON));
      const [item] = (await service.search({ q: 'jack' })).items;
      expect(item).not.toHaveProperty('centroid');
    });

    it('defaults the limit to 10 and passes an explicit one through', async () => {
      await service.search({ q: 'jack' });
      expect(lastRequest().size).toBe(10);
      await service.search({ q: '641', limit: 25 });
      expect(lastRequest().size).toBe(25);
    });
  });

  describe('search: shard-copy preference', () => {
    const preferenceOf = async (
      input: Parameters<RegionService['search']>[0],
    ) => {
      await service.search(input);
      return lastRequest().preference;
    };

    it('keeps one preference across limits and list order', async () => {
      const preferences = [
        await preferenceOf({
          q: 'jack',
          types: ['state', 'county'],
          states: ['MO', 'KS'],
        }),
        await preferenceOf({
          q: ' jack ',
          types: ['county', 'state'],
          states: ['KS', 'MO'],
          limit: 25,
        }),
      ];

      expect(preferences[0]).toEqual(expect.any(String));
      expect(preferences[0]).not.toMatch(/^_/);
      expect(new Set(preferences).size).toBe(1);
    });

    it('uses a different preference for a different search', async () => {
      const preferences = [
        await preferenceOf({ q: 'jack' }),
        await preferenceOf({ q: 'jackson' }),
        await preferenceOf({ q: 'jack', types: ['county'] }),
        await preferenceOf({ q: 'jack', states: ['MO'] }),
      ];

      expect(new Set(preferences).size).toBe(4);
    });
  });

  describe('get', () => {
    it('looks the Region up by exact id', async () => {
      search.mockResolvedValue(hits(JACKSON));
      await service.get('county:29095');
      const req = lastRequest();
      expect(req.index).toBe('regions');
      expect(req.query).toEqual({ term: { id: 'county:29095' } });
      expect(req._source).toEqual(
        expect.arrayContaining(['geometry', 'attribution', 'fips', 'zip']),
      );
    });

    it('returns boundary and attribution, omitting absent fields', async () => {
      search.mockResolvedValue(hits(JACKSON));
      expect(await service.get('county:29095')).toEqual({
        id: 'county:29095',
        type: 'county',
        name: 'Jackson County, MO',
        state: 'MO',
        fips: '29095',
        geometry: JACKSON.geometry,
        attribution: JACKSON.attribution,
      });
    });

    it('404s an unknown id', async () => {
      await expect(service.get('county:99999')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('downstream failures', () => {
    it('maps a timeout to 503', async () => {
      search.mockRejectedValue(new errors.TimeoutError('slow'));
      await expect(service.search({ q: 'jack' })).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('maps any other failure to 502', async () => {
      search.mockRejectedValue(new Error('boom'));
      await expect(service.get('state:MO')).rejects.toBeInstanceOf(
        BadGatewayException,
      );
    });
  });

  describe('assertExist', () => {
    const found = (...ids: string[]) =>
      mget.mockResolvedValueOnce({
        docs: ids.map((_id) => ({ _index: 'regions_v1', _id, found: true })),
      });

    it('skips the lookup for no ids', async () => {
      mget.mockClear();
      await service.assertExist([]);
      expect(mget).not.toHaveBeenCalled();
    });

    it('checks every id with one mget against the regions alias', async () => {
      found('state:MO', 'zip:63110');
      await service.assertExist(['state:MO', 'zip:63110']);
      expect(mget).toHaveBeenCalledWith({
        index: 'regions',
        ids: ['state:MO', 'zip:63110'],
        _source: false,
      });
    });

    it('400s naming every unknown id', async () => {
      mget.mockResolvedValueOnce({
        docs: [
          { _index: 'regions', _id: 'zip:00000', found: false },
          { _index: 'regions_v1', _id: 'state:MO', found: true },
        ],
      });
      const failure = service.assertExist(['zip:00000', 'state:MO']);
      await expect(failure).rejects.toBeInstanceOf(BadRequestException);
      await expect(failure).rejects.toThrow('Unknown Region id(s): zip:00000');
    });

    it('maps a failed lookup to 502', async () => {
      mget.mockRejectedValueOnce(new Error('boom'));
      await expect(service.assertExist(['state:MO'])).rejects.toBeInstanceOf(
        BadGatewayException,
      );
    });
  });
  describe('a Region that could not be read is not an unknown Region', () => {
    const shardFailure = () =>
      mget.mockResolvedValueOnce({
        docs: [
          {
            _index: 'regions_v1',
            _id: 'county:53033',
            error: { type: 'no_shard_available_action_exception' },
          },
        ],
      });

    it.each([
      ['assertExist', () => service.assertExist(['county:53033'])],
      ['getSummaries', () => service.getSummaries(['county:53033'])],
      ['findSummaries', () => service.findSummaries(['county:53033'])],
    ])('%s answers 502, never 400', async (_name, read) => {
      shardFailure();
      await expect(read()).rejects.toBeInstanceOf(BadGatewayException);
    });

    it.each([
      ['a failed shard', { _shards: { failed: 1 } }],
      ['a timeout', { timed_out: true }],
    ])('get answers 502, never 404, after %s', async (_name, partial) => {
      search.mockResolvedValue({ ...hits(), ...partial });
      await expect(service.get('county:53033')).rejects.toBeInstanceOf(
        BadGatewayException,
      );
    });

    it('get keeps a Region found in a partial reply', async () => {
      search.mockResolvedValue({ ...hits(JACKSON), _shards: { failed: 1 } });
      await expect(service.get('county:29095')).resolves.toMatchObject({
        id: 'county:29095',
      });
    });
  });

  describe('namedIn', () => {
    it('searches place, county and ZIP Regions of the states by name, alias and ZIP', async () => {
      search.mockResolvedValue(
        hits({
          id: 'place:5367000',
          type: 'place',
          name: 'Spokane',
          state: 'WA',
          centroid: [-117.4, 47.65],
          aliases: ['Spokane city'],
        }),
      );

      const found = await service.namedIn(
        { names: ['food', 'spokane'], zips: ['98901'] },
        ['WA'],
      );

      const req = lastRequest();
      expect(req.index).toBe('regions');
      expect(req.size).toBe(100);
      expect(req._source).toEqual([
        'id',
        'type',
        'name',
        'state',
        'centroid',
        'aliases',
      ]);
      expect(req.query.bool.filter).toEqual([
        { terms: { type: ['place', 'county', 'zip'] } },
        { terms: { state: ['WA'] } },
      ]);
      expect(req.query.bool.should).toEqual([
        { match_phrase: { name: 'food' } },
        { match_phrase: { name: 'spokane' } },
        { terms: { aliases: ['food', 'spokane'] } },
        { terms: { zip: ['98901'] } },
      ]);
      expect(req.query.bool.minimum_should_match).toBe(1);
      expect(found).toEqual([
        {
          region: {
            id: 'place:5367000',
            type: 'place',
            name: 'Spokane',
            state: 'WA',
            centroid: { lat: 47.65, lng: -117.4 },
          },
          names: ['Spokane', 'Spokane city'],
        },
      ]);
    });

    it('leaves out the alias and ZIP clauses when there are no such slices', async () => {
      await service.namedIn({ names: [], zips: ['98901'] }, ['WA']);
      expect(lastRequest().query.bool.should).toEqual([
        { terms: { zip: ['98901'] } },
      ]);
    });

    it.each([
      [{ names: [], zips: [] }, ['WA']],
      [{ names: ['spokane'], zips: [] }, []],
    ])('makes no call for empty input %j %j', async (slices, states) => {
      expect(await service.namedIn(slices, states)).toEqual([]);
      expect(search).not.toHaveBeenCalled();
    });

    it.each([
      ['timed out', { timed_out: true }],
      ['a failed shard', { _shards: { total: 2, successful: 1, failed: 1 } }],
    ])(
      'throws on a partial reply (%s), so no partial answer is cached',
      async (_, partial) => {
        search.mockResolvedValue({ ...hits(), ...partial });
        await expect(
          service.namedIn({ names: ['spokane'], zips: [] }, ['WA']),
        ).rejects.toThrow('Region named in: partial reply');
      },
    );
  });
});

describe('RegionService area search', () => {
  const search = jest.fn();
  const mget = jest.fn();
  const service = new RegionService({
    search,
    mget,
  } as unknown as ElasticsearchService);
  const found = (...sources: { id: string }[]) => ({
    docs: sources.map((s) => ({ _id: s.id, found: true, _source: s })),
  });
  const containing = (...sources: object[]) => ({
    hits: { hits: sources.map((s) => ({ _source: s })) },
  });
  const SEATTLE = {
    id: 'place:5363000',
    type: 'place',
    name: 'Seattle',
    state: 'WA',
    centroid: [-122.33, 47.62],
  };
  const KING = {
    id: 'county:53033',
    type: 'county',
    name: 'King County, WA',
    state: 'WA',
  };
  const hit = (place_type: string, name: string, state_code = 'WA') => ({
    coordinates: [-122.33, 47.6] as [number, number],
    place_type: [place_type],
    name,
    state_code,
  });

  beforeEach(() => jest.clearAllMocks());

  describe('getSummaries', () => {
    it('returns the Regions in the order asked', async () => {
      mget.mockResolvedValue(found(SEATTLE, KING));

      const regions = await service.getSummaries([KING.id, SEATTLE.id]);

      expect(regions.map((r) => r.id)).toEqual([KING.id, SEATTLE.id]);
      expect(regions[1].centroid).toEqual({ lat: 47.62, lng: -122.33 });
    });

    it('400s naming every unknown id', async () => {
      mget.mockResolvedValue(found(KING));

      await expect(
        service.getSummaries([KING.id, 'zip:00000']),
      ).rejects.toThrow('Unknown Region id(s): zip:00000');
    });
  });

  describe('findSummaries', () => {
    it('leaves out unknown ids', async () => {
      mget.mockResolvedValue(found(KING));

      const byId = await service.findSummaries([KING.id, 'zip:00000']);

      expect([...byId.keys()]).toEqual([KING.id]);
    });

    it('makes no call for no ids', async () => {
      await expect(service.findSummaries([])).resolves.toEqual(new Map());
      expect(mget).not.toHaveBeenCalled();
    });
  });

  describe('regionOf', () => {
    it('names a state by its code', async () => {
      mget.mockResolvedValue(found({ id: 'state:WA', type: 'state' } as any));

      const region = await service.regionOf(hit('region', 'Washington'));

      expect(mget.mock.calls[0][0].ids).toEqual(['state:WA']);
      expect(region?.id).toBe('state:WA');
    });

    it('names a ZIP by its digits, and is null for a ZIP with no Region (PO box)', async () => {
      mget.mockResolvedValueOnce(found({ id: 'zip:98101' }));
      mget.mockResolvedValueOnce({
        docs: [{ _id: 'zip:21021', found: false }],
      });

      expect((await service.regionOf(hit('postcode', '98101')))?.id).toBe(
        'zip:98101',
      );
      expect(await service.regionOf(hit('postcode', '21021'))).toBeNull();
    });

    it('takes the county containing a district hit', async () => {
      search.mockResolvedValue(containing(KING));

      const region = await service.regionOf(hit('district', 'King County'));

      expect(region?.id).toBe('county:53033');
      expect(JSON.stringify(search.mock.calls[0][0].query)).toContain(
        '{"term":{"type":"county"}}',
      );
    });

    it('takes the place containing the hit only when its name matches', async () => {
      const cdp = { ...SEATTLE, id: 'place:5300001', name: 'White Center' };
      search.mockResolvedValue(containing(cdp, SEATTLE));

      expect((await service.regionOf(hit('place', 'Seattle')))?.id).toBe(
        'place:5363000',
      );
    });

    it('takes a GNIS community, with an id the search accepts back', async () => {
      search.mockResolvedValue(
        containing({
          ...SEATTLE,
          id: 'place:gnis:01522828',
          name: 'Mazama',
          place_type: 'community',
          aliases: [],
        }),
      );

      const region = await service.regionOf(hit('place', 'Mazama'));

      expect(region?.id).toBe('place:gnis:01522828');
      expect(region?.id).toMatch(REGION_ID_PATTERN);
    });

    it('matches a Census alias, ignoring case and accents', async () => {
      search.mockResolvedValue(
        containing({
          ...SEATTLE,
          name: 'Aberdeen',
          aliases: ['Aberdeen city'],
        }),
      );

      expect(
        await service.regionOf(hit('place', 'ABERDEEN CITY')),
      ).not.toBeNull();
    });

    it('is null for a place with no Region of its name (no county fallback)', async () => {
      search.mockResolvedValue(
        containing({ ...SEATTLE, id: 'place:5300001', name: 'White Center' }),
      );

      expect(await service.regionOf(hit('place', 'Burien'))).toBeNull();
    });

    it('ignores a Region in another state', async () => {
      search.mockResolvedValue(containing({ ...KING, state: 'OR' }));

      expect(await service.regionOf(hit('district', 'King County'))).toBeNull();
    });

    it.each(['address', 'poi', 'neighborhood', 'locality', 'country'])(
      'is null for a %s',
      async (placeType) => {
        expect(await service.regionOf(hit(placeType, 'x'))).toBeNull();
        expect(search).not.toHaveBeenCalled();
        expect(mget).not.toHaveBeenCalled();
      },
    );

    it('is null without a US state code', async () => {
      expect(
        await service.regionOf({
          ...hit('place', 'Seattle'),
          state_code: undefined,
        }),
      ).toBeNull();
    });
  });

  describe('get', () => {
    it("leaves a place's seed provenance out of attribution", async () => {
      search.mockResolvedValue(
        containing({
          ...SEATTLE,
          geometry: { type: 'Polygon', coordinates: [] },
          attribution: { boundary_feature: { big: true }, census: {} },
        }),
      );

      const region = await service.get(SEATTLE.id);

      expect(region.attribution).toBeUndefined();
      expect(region.geometry).toEqual({ type: 'Polygon', coordinates: [] });
    });
  });
});
