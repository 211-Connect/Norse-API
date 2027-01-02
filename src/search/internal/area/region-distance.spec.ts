import {
  milesToOutline,
  orderByRegion,
  orderByRegionDistance,
  orderByRegionHybrid,
  outlineCentre,
  REGION_PROXIMITY_WEIGHT,
} from './region-distance';

const square = {
  type: 'Polygon',
  coordinates: [
    [
      [-122.5, 47.2],
      [-122.4, 47.2],
      [-122.4, 47.3],
      [-122.5, 47.3],
      [-122.5, 47.2],
    ],
  ],
};

describe('milesToOutline', () => {
  it('is 0 inside the outline', () => {
    expect(milesToOutline([-122.45, 47.25], square)).toBe(0);
  });

  it('measures from the edge, not the center', () => {
    const miles = milesToOutline([-122.45, 47.4], square);
    expect(miles).toBeGreaterThan(6.8);
    expect(miles).toBeLessThan(7.1);
  });

  it('reads a MultiPolygon', () => {
    const multi = { type: 'MultiPolygon', coordinates: [square.coordinates] };
    expect(milesToOutline([-122.45, 47.25], multi)).toBe(0);
  });

  it('treats a hole as outside', () => {
    const hole = [
      [-122.46, 47.24],
      [-122.44, 47.24],
      [-122.44, 47.26],
      [-122.46, 47.26],
      [-122.46, 47.24],
    ];
    const ring = {
      type: 'Polygon',
      coordinates: [square.coordinates[0], hole],
    };
    expect(milesToOutline([-122.45, 47.25], ring)).toBeGreaterThan(0);
  });
});

describe('orderByRegion', () => {
  const k = 60;
  const weight = REGION_PROXIMITY_WEIGHT;

  it('uses weight 4', () => {
    expect(REGION_PROXIMITY_WEIGHT).toBe(4);
  });

  it('log band: inside, then 0.8 mi, then 5 mi at equal relevance', () => {
    const order = ['five', 'near', 'in'];
    const relevance = new Map(order.map((key) => [key, 0.03]));
    const miles = new Map<string, number | undefined>([
      ['five', 5],
      ['near', 0.8],
      ['in', 0],
    ]);
    expect(
      orderByRegion({ order, relevance, miles, bandMiles: 10, weight, k }),
    ).toEqual(['in', 'near', 'five']);
  });

  it('strong relevance just outside the edge beats weak inside', () => {
    const order = ['edge', 'in'];
    const relevance = new Map([
      ['edge', 0.06],
      ['in', 0.03],
    ]);
    const miles = new Map<string, number | undefined>([
      ['edge', 0.3],
      ['in', 0],
    ]);
    expect(
      orderByRegion({ order, relevance, miles, bandMiles: 10, weight, k })[0],
    ).toBe('edge');
  });

  it('puts every in-band service above every out-of-band one', () => {
    const order = ['far', 'band', 'in', 'virtual'];
    const relevance = new Map([
      ['far', 0.05],
      ['band', 0.04],
      ['in', 0.035],
      ['virtual', 0.03],
    ]);
    const miles = new Map<string, number | undefined>([
      ['far', 30],
      ['band', 5],
      ['in', 0],
      ['virtual', undefined],
    ]);
    const ids = orderByRegion({
      order,
      relevance,
      miles,
      bandMiles: 10,
      weight,
      k,
    });
    expect(ids[ids.length - 1]).toBe('far');
  });

  it('radius 0 ranks by rank votes, in-town first at equal relevance', () => {
    const order = ['far', 'in'];
    const relevance = new Map([
      ['far', 0.05],
      ['in', 0.05],
    ]);
    const miles = new Map<string, number | undefined>([
      ['far', 30],
      ['in', 0],
    ]);
    expect(
      orderByRegion({ order, relevance, miles, bandMiles: 0, weight, k })[0],
    ).toBe('in');
  });

  it('keeps the original position on a tie', () => {
    const order = ['a', 'b'];
    const relevance = new Map([
      ['a', 0.03],
      ['b', 0.03],
    ]);
    const miles = new Map<string, number | undefined>();
    expect(
      orderByRegion({ order, relevance, miles, bandMiles: 5, weight, k }),
    ).toEqual(['a', 'b']);
  });
});

describe('orderByRegionDistance', () => {
  it('sorts by miles, no miles last, ties by position', () => {
    const miles = new Map<string, number | undefined>([
      ['a', 5],
      ['b', undefined],
      ['c', 0],
      ['d', 5],
    ]);
    expect(
      orderByRegionDistance({ order: ['a', 'b', 'c', 'd'], miles }),
    ).toEqual(['c', 'a', 'd', 'b']);
  });
});

describe('orderByRegionHybrid', () => {
  const relevance = new Map([
    ['inNear', 1],
    ['inFar', 1],
    ['outside', 1],
  ]);
  it('puts 0 miles (inside the outline) first at equal relevance and keeps the band', () => {
    const miles = new Map<string, number | undefined>([
      ['inNear', 0],
      ['inFar', 8],
      ['outside', 40],
    ]);
    expect(
      orderByRegionHybrid({
        order: ['outside', 'inFar', 'inNear'],
        relevance,
        miles,
        bandMiles: 25,
        milesToSimilarServices: [0, 5, 10],
      }),
    ).toEqual(['inNear', 'inFar', 'outside']);
  });
});

describe('outlineCentre', () => {
  const square = (lon: number, lat: number, side: number) => [
    [lon, lat],
    [lon + side, lat],
    [lon + side, lat + side],
    [lon, lat + side],
    [lon, lat],
  ];
  it('gives the middle of all the outlines together', () => {
    const [lon, lat] = outlineCentre([
      { type: 'Polygon', coordinates: [square(10, 0, 1)] },
      {
        type: 'MultiPolygon',
        coordinates: [[square(12, 0, 1)], [square(12, 2, 2)]],
      },
    ])!;
    expect(lon).toBeCloseTo(12);
    expect(lat).toBeCloseTo(2);
  });
  it('has no middle without an outline', () => {
    expect(outlineCentre([])).toBeUndefined();
  });
});
