import { SearchUtilsService } from './search-utils.service';
import { AreaFilter } from './internal/area/area-match';

const shape = (field: string, id: string) => ({
  geo_shape: {
    [field]: {
      indexed_shape: { index: 'regions', id, path: 'geometry' },
      relation: 'intersects',
    },
  },
});
const located = (id: string) => shape('location.point', id);
const serving = (id: string) => shape('service_area', id);
const hasLocation = { exists: { field: 'location.point' } };
const hasServiceArea = { exists: { field: 'service_area' } };
const unlocatedAll = { bool: { must_not: [hasLocation, hasServiceArea] } };
const unlocatedVirtual = {
  bool: {
    must_not: [hasLocation, hasServiceArea],
    filter: [{ term: { 'location.physical_address.type': 'virtual' } }],
  },
};

const area = (overrides: Partial<AreaFilter> = {}): AreaFilter => ({
  regionIds: ['county:53033'],
  distance: 0,
  radiusMatch: 'located',
  unlocated: 'none',
  ...overrides,
});

const grownA = { type: 'Polygon', coordinates: [[[1, 1]]] };
const grownB = { type: 'Polygon', coordinates: [[[2, 2]]] };
const inline = (field: string, shape: unknown) => ({
  geo_shape: { [field]: { shape, relation: 'intersects' } },
});

describe('SearchUtilsService.buildRegionFilter (area search)', () => {
  it('area only: a location inside OR a service area overlapping the Region', () => {
    expect(SearchUtilsService.buildRegionFilter(area())).toEqual({
      bool: {
        should: [located('county:53033'), serving('county:53033')],
        minimum_should_match: 1,
      },
    });
  });

  it('with a radius: also a location inside the grown Region', () => {
    expect(
      SearchUtilsService.buildRegionFilter(
        area({ distance: 10, reach: [grownA] }),
      ),
    ).toEqual({
      bool: {
        should: [
          located('county:53033'),
          serving('county:53033'),
          inline('location.point', grownA),
        ],
        minimum_should_match: 1,
      },
    });
  });

  it('radius_match serving: a service area reaching into the grown Region', () => {
    const filter = SearchUtilsService.buildRegionFilter(
      area({ distance: 10, radiusMatch: 'serving', reach: [grownA] }),
    ) as { bool: { should: unknown[] } };
    expect(filter.bool.should[2]).toEqual(inline('service_area', grownA));
  });

  it('a Region whose grown outline could not be built is searched as its outline', () => {
    expect(
      SearchUtilsService.buildRegionFilter(
        area({ distance: 10, reach: [null] }),
      ),
    ).toEqual(SearchUtilsService.buildRegionFilter(area()));
  });

  it('distance 0 ignores any grown outline', () => {
    expect(
      SearchUtilsService.buildRegionFilter(area({ reach: [grownA] })),
    ).toEqual(SearchUtilsService.buildRegionFilter(area()));
  });

  it('with unlocated=all also matches resources with neither field', () => {
    const filter = SearchUtilsService.buildRegionFilter(
      area({ unlocated: 'all' }),
    ) as { bool: { should: unknown[] } };
    expect(filter.bool.should[filter.bool.should.length - 1]).toEqual(
      unlocatedAll,
    );
  });

  it('with unlocated=virtual also matches virtual services with neither field', () => {
    const filter = SearchUtilsService.buildRegionFilter(
      area({ unlocated: 'virtual', distance: 5, reach: [grownA] }),
    ) as { bool: { should: unknown[] } };
    expect(filter.bool.should[filter.bool.should.length - 1]).toEqual(
      unlocatedVirtual,
    );
  });

  it('matches any of several Regions', () => {
    const filter = SearchUtilsService.buildRegionFilter(
      area({
        regionIds: ['county:53033', 'county:53053'],
        distance: 5,
        reach: [grownA, grownB],
      }),
    );
    expect(filter).toEqual({
      bool: {
        should: [
          located('county:53033'),
          located('county:53053'),
          serving('county:53033'),
          serving('county:53053'),
          inline('location.point', grownA),
          inline('location.point', grownB),
        ],
        minimum_should_match: 1,
      },
    });
  });
});

describe('SearchUtilsService.buildRegionFilter with Region cores (ISS-2954)', () => {
  const coreA = { type: 'Polygon', coordinates: [[[3, 3]]] };
  const within = (id: string) => ({
    geo_shape: {
      service_area: {
        indexed_shape: { index: 'regions', id, path: 'geometry' },
        relation: 'within',
      },
    },
  });
  const servingCore = (id: string, core: unknown) => ({
    bool: {
      should: [inline('service_area', core), within(id)],
      minimum_should_match: 1,
    },
  });

  it('a service area must reach the core or lie wholly within the Region; locations keep the outline', () => {
    expect(
      SearchUtilsService.buildRegionFilter(area({ cores: [coreA] })),
    ).toEqual({
      bool: {
        should: [located('county:53033'), servingCore('county:53033', coreA)],
        minimum_should_match: 1,
      },
    });
  });

  it('a Region without a core keeps the full outline test', () => {
    const filter = SearchUtilsService.buildRegionFilter(
      area({ regionIds: ['county:53033', 'zip:98948'], cores: [coreA, null] }),
    );
    expect(filter.bool?.should).toEqual([
      located('county:53033'),
      located('zip:98948'),
      servingCore('county:53033', coreA),
      serving('zip:98948'),
    ]);
  });

  it('the radius still grows the full outline', () => {
    const filter = SearchUtilsService.buildRegionFilter(
      area({
        distance: 5,
        radiusMatch: 'serving',
        reach: [grownA],
        cores: [coreA],
      }),
    );
    expect(filter.bool?.should).toEqual([
      located('county:53033'),
      servingCore('county:53033', coreA),
      inline('service_area', grownA),
    ]);
  });
});

describe('SearchUtilsService.buildFilters with an area', () => {
  it('replaces the coords, radius and geo_type rules', () => {
    const filters = SearchUtilsService.buildFilters(
      {},
      [-122.3, 47.6],
      25,
      undefined,
      'proximity',
      undefined,
      undefined,
      area(),
    );
    expect(filters).toEqual([SearchUtilsService.buildRegionFilter(area())]);
  });

  it('keeps the organization scope', () => {
    const filters = SearchUtilsService.buildFilters(
      {},
      undefined,
      0,
      undefined,
      undefined,
      undefined,
      'org-1',
      area(),
    );
    expect(filters[0]).toEqual({ term: { 'organization.id': 'org-1' } });
    expect(filters).toHaveLength(2);
  });

  it('builds the same filters as before without an area', () => {
    const build = (...rest: [undefined?, undefined?, undefined?]) =>
      SearchUtilsService.buildFilters(
        {},
        [-122.3, 47.6],
        25,
        undefined,
        undefined,
        ...rest,
      );
    expect(build(undefined, undefined, undefined)).toEqual(build(undefined));
  });
});
