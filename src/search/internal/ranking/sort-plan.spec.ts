import { sortPlanOf } from './sort-plan';

const point = [-122.3, 47.6];
const outline = { type: 'Polygon', coordinates: [] };
const plan = (over: Partial<Parameters<typeof sortPlanOf>[0]> = {}) =>
  sortPlanOf({
    v2: true,
    sort: undefined,
    coords: undefined,
    area: undefined,
    ...over,
  });

describe('sortPlanOf', () => {
  it('no sort, no point: the fused order, no distances', () => {
    expect(plan()).toEqual({
      orderedByFusion: true,
      outlines: undefined,
      nearYou: false,
      bestFirst: true,
      strictDistance: false,
      wantsMeters: false,
    });
  });
  it('relevance with a point is a near-you list', () => {
    expect(plan({ coords: point })).toMatchObject({
      nearYou: true,
      wantsMeters: true,
      strictDistance: false,
    });
  });
  it('a region turns the near-you list off', () => {
    const area = { regionIds: ['r1'], outlines: [outline] };
    expect(plan({ coords: point, area })).toMatchObject({
      nearYou: false,
      wantsMeters: false,
      outlines: [outline],
    });
  });
  it('distance with a point is strict in v2 only', () => {
    const byDistance = { sort: 'distance' as const, coords: point };
    expect(plan(byDistance)).toMatchObject({
      strictDistance: true,
      orderedByFusion: false,
      wantsMeters: true,
    });
    expect(plan({ ...byDistance, v2: false })).toMatchObject({
      strictDistance: false,
      wantsMeters: false,
    });
  });
  it('distance without a point falls back to relevance; outlines stop best first', () => {
    expect(plan({ sort: 'distance' })).toMatchObject({
      orderedByFusion: true,
      bestFirst: true,
    });
    const area = { regionIds: ['r1'], outlines: [null, outline] };
    expect(plan({ sort: 'distance', area })).toMatchObject({
      orderedByFusion: true,
      bestFirst: false,
      outlines: [outline],
    });
  });
  it('outlines that all failed to load count as none', () => {
    const area = { regionIds: ['r1'], outlines: [null] };
    expect(plan({ area }).outlines).toBeUndefined();
  });
  it('sort by name: no fused order, no distances', () => {
    expect(plan({ sort: 'name', coords: point })).toMatchObject({
      orderedByFusion: false,
      bestFirst: false,
      wantsMeters: false,
    });
  });
});
