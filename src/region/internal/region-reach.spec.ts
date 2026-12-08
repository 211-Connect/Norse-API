import type { Polygon, Position } from 'geojson';
import { REACH_MAX_POINTS, countPoints, reachGeometry } from './region-reach';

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
