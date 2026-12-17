import type { Polygon, Position } from 'geojson';
import {
  CORE_MAX_POINTS,
  REACH_MAX_POINTS,
  coreGeometry,
  countPoints,
  reachGeometry,
} from './region-reach';

// A 0.2° × 0.2° square around Toppenish, WA (lat ≈ 46.4).
const LAT = 46.4;
const LON = -120.3;
const square: Polygon = {
  type: 'Polygon',
  coordinates: [
    [
      [LON - 0.1, LAT - 0.1],
      [LON + 0.1, LAT - 0.1],
      [LON + 0.1, LAT + 0.1],
      [LON - 0.1, LAT + 0.1],
      [LON - 0.1, LAT - 0.1],
    ],
  ],
};

const MILES_PER_DEG_LAT = 69.05;
const milesPerDegLon = (lat: number) =>
  MILES_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);

function inRing([x, y]: Position, ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

const inside = (
  point: Position,
  geometry: { type: string; coordinates: unknown },
) => {
  const polygons = (
    geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates
  ) as Position[][][];
  return polygons.some(
    ([outer, ...holes]) =>
      inRing(point, outer) && !holes.some((hole) => inRing(point, hole)),
  );
};

describe('reachGeometry', () => {
  it('is null for 0 miles or a geometry that is not an outline', () => {
    expect(reachGeometry(square, 0)).toBeNull();
    expect(reachGeometry(square, -5)).toBeNull();
    expect(reachGeometry({ type: 'Point', coordinates: [0, 0] }, 5)).toBeNull();
    expect(reachGeometry(undefined, 5)).toBeNull();
  });

  it.each([1, 10, 25, 100])(
    'covers every point %i miles past the edge, never far beyond',
    (miles) => {
      const grown = reachGeometry(square, miles)!;
      expect(grown).not.toBeNull();
      const east = LON + 0.1 + miles / milesPerDegLon(LAT);
      const north = LAT + 0.1 + miles / MILES_PER_DEG_LAT;
      // A corner: the diagonal at `miles` from the square's corner.
      const d = miles / Math.SQRT2;

      // At the radius (less a hair for rounding): inside.
      const hair = 0.999;
      expect(
        inside([LON + 0.1 + (hair * miles) / milesPerDegLon(LAT), LAT], grown),
      ).toBe(true);
      expect(
        inside([LON, LAT + 0.1 + (hair * miles) / MILES_PER_DEG_LAT], grown),
      ).toBe(true);
      expect(
        inside(
          [
            LON + 0.1 + (hair * d) / milesPerDegLon(LAT + 0.1),
            LAT + 0.1 + (hair * d) / MILES_PER_DEG_LAT,
          ],
          grown,
        ),
      ).toBe(true);
      // The outline itself: inside.
      expect(inside([LON, LAT], grown)).toBe(true);

      // Half a mile plus 2 % beyond: outside.
      const over = 0.5 + miles * 0.02;
      expect(inside([east + over / milesPerDegLon(LAT), LAT], grown)).toBe(
        false,
      );
      expect(inside([LON, north + over / MILES_PER_DEG_LAT], grown)).toBe(
        false,
      );
    },
  );

  it('keeps a detailed outline under the point cap', () => {
    // A jagged ring: 20,000 points.
    const ring: Position[] = [];
    for (let i = 0; i < 20000; i++) {
      const a = (i / 20000) * 2 * Math.PI;
      const r = 0.5 + (i % 2 ? 0.0004 : 0);
      ring.push([LON + r * Math.cos(a), LAT + r * Math.sin(a)]);
    }
    ring.push(ring[0]);
    const grown = reachGeometry({ type: 'Polygon', coordinates: [ring] }, 5)!;
    expect(countPoints(grown)).toBeLessThanOrEqual(REACH_MAX_POINTS);
  });
});

describe('coreGeometry (ISS-2954)', () => {
  const KM_PER_DEG_LAT = 111.2;
  const kmPerDegLon = (lat: number) =>
    KM_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);
  /** A point `km` in from the square's west edge, at its middle. */
  const inFromWest = (sq: Polygon, km: number): Position => {
    const [[west, south], , [, north]] = sq.coordinates[0];
    const lat = (south + north) / 2;
    return [west + km / kmPerDegLon(lat), lat];
  };
  const box = (lon: number, lat: number, half: number): Polygon => ({
    type: 'Polygon',
    coordinates: [
      [
        [lon - half, lat - half],
        [lon + half, lat - half],
        [lon + half, lat + half],
        [lon - half, lat + half],
        [lon - half, lat - half],
      ],
    ],
  });

  it('is null for a geometry that is not an outline', () => {
    expect(coreGeometry({ type: 'Point', coordinates: [0, 0] })).toBeNull();
    expect(coreGeometry(undefined)).toBeNull();
  });

  it('pulls a county-sized Region in by 750 m', () => {
    // `square`: about 15 × 22 km.
    const core = coreGeometry(square)!;
    expect(inside(inFromWest(square, 0.7), core)).toBe(false);
    expect(inside(inFromWest(square, 0.8), core)).toBe(true);
    expect(inside([LON, LAT], core)).toBe(true);
  });

  it('pulls a ZIP-sized Region in by the same 750 m', () => {
    const zip = box(LON, LAT, 0.03); // about 4.6 × 6.7 km
    const core = coreGeometry(zip)!;
    expect(inside(inFromWest(zip, 0.7), core)).toBe(false);
    expect(inside(inFromWest(zip, 0.8), core)).toBe(true);
  });

  it('keeps a downtown ZIP narrower than 1.5 km whole', () => {
    const zip = box(LON, LAT, 0.006); // about 0.9 × 1.3 km
    expect(coreGeometry(zip)).toEqual(zip);
  });

  it('keeps a part too narrow to survive whole', () => {
    const strip: Polygon = {
      type: 'Polygon',
      coordinates: [
        [
          [LON, LAT],
          [LON + 0.1, LAT],
          [LON + 0.1, LAT + 0.003],
          [LON, LAT + 0.003],
          [LON, LAT],
        ],
      ],
    };
    const core = coreGeometry(strip)!;
    expect(inside([LON + 0.05, LAT + 0.0015], core)).toBe(true);
  });

  it('shrinks each part of a MultiPolygon on its own; a vanishing island stays whole', () => {
    const island = box(LON + 0.5, LAT, 0.001); // about 150 m across
    const core = coreGeometry({
      type: 'MultiPolygon',
      coordinates: [
        square.coordinates,
        box(LON + 0.3, LAT, 0.03).coordinates,
        island.coordinates,
      ],
    })!;
    expect(core.type).toBe('MultiPolygon');
    expect(core.coordinates).toHaveLength(3);
    expect(inside(inFromWest(square, 0.7), core)).toBe(false);
    expect(inside(inFromWest(box(LON + 0.3, LAT, 0.03), 0.7), core)).toBe(
      false,
    );
    expect(inside(inFromWest(box(LON + 0.3, LAT, 0.03), 0.8), core)).toBe(true);
    expect(inside([LON + 0.5, LAT], core)).toBe(true);
  });

  it('grows holes by the same inset', () => {
    const hole = box(LON, LAT, 0.02).coordinates[0].slice().reverse();
    const withHole: Polygon = {
      type: 'Polygon',
      coordinates: [square.coordinates[0], hole],
    };
    const core = coreGeometry(withHole)!;
    // 0.5 km outside the hole's west edge: in the Region, not in its core.
    const holeWest = LON - 0.02;
    expect(inside([holeWest - 0.5 / kmPerDegLon(LAT), LAT], withHole)).toBe(
      true,
    );
    expect(inside([holeWest - 0.5 / kmPerDegLon(LAT), LAT], core)).toBe(false);
    expect(inside([holeWest - 1.5 / kmPerDegLon(LAT), LAT], core)).toBe(true);
  });

  it('keeps a detailed outline under the point cap', () => {
    const ring: Position[] = [];
    for (let i = 0; i < 20000; i++) {
      const a = (i / 20000) * 2 * Math.PI;
      const r = 0.5 + (i % 2 ? 0.0004 : 0);
      ring.push([LON + r * Math.cos(a), LAT + r * Math.sin(a)]);
    }
    ring.push(ring[0]);
    const core = coreGeometry({ type: 'Polygon', coordinates: [ring] })!;
    expect(countPoints(core)).toBeLessThanOrEqual(CORE_MAX_POINTS);
  });
});
