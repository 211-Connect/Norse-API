import { resolveArea } from './resolve-area';

const regionService = { getSummaries: jest.fn(async () => []) };
const grown = { type: 'Polygon', coordinates: [[[0, 0]]] };
const regionReach: any = {
  reach: jest.fn(async (_id: string, miles: number) =>
    miles > 0 ? (grown as any) : null,
  ),
};
const regionOutline = { type: 'Polygon', coordinates: [[[1, 1]]] };
const outlineFor = jest.fn(async (id: string) =>
  id === 'zip:bad' ? null : ({ ...regionOutline, id } as any),
);
const regionCore = { type: 'Polygon', coordinates: [[[2, 2]]] };
const coreFor = jest.fn(async (id: string) =>
  id.startsWith('zip:bad') ? null : ({ ...regionCore, id } as any),
);
Object.assign(regionReach, { outline: outlineFor, core: coreFor });
const query = (extra: Record<string, unknown> = {}) =>
  ({ region: ['county:53033'], ...extra }) as any;
const run = (
  config: Record<string, unknown>,
  q: Record<string, unknown> = {},
  opts?: { rankingVersion?: 'v1' | 'v2'; regionDistance?: boolean },
) =>
  resolveArea(query(q), regionService, regionReach, async () => config, opts);

describe('resolveArea unlocated default', () => {
  it.each(['all', 'none'] as const)(
    'tenant %s: v1 uses it, v2 uses virtual',
    async (value) => {
      const cfg = { unlocated_in_area_search: value };
      expect((await run(cfg)).area?.unlocated).toBe(value);
      expect(
        (await run(cfg, {}, { rankingVersion: 'v1' })).area?.unlocated,
      ).toBe(value);
      expect(
        (await run(cfg, {}, { rankingVersion: 'v2' })).area?.unlocated,
      ).toBe('virtual');
    },
  );

  it('legacy boolean true: v1 all, v2 virtual', async () => {
    const cfg = { include_unlocated_in_area_search: true };
    expect((await run(cfg)).area?.unlocated).toBe('all');
    expect((await run(cfg, {}, { rankingVersion: 'v2' })).area?.unlocated).toBe(
      'virtual',
    );
  });

  it('a caller unlocated wins in both versions', async () => {
    const cfg = { unlocated_in_area_search: 'none' };
    for (const rankingVersion of ['v1', 'v2'] as const) {
      expect(
        (await run(cfg, { unlocated: 'all' }, { rankingVersion })).area
          ?.unlocated,
      ).toBe('all');
    }
  });

  it('resolved.unlocated echoes the v2 value', async () => {
    const out = await run(
      { unlocated_in_area_search: 'all' },
      {},
      { rankingVersion: 'v2' },
    );
    expect(out.resolved?.unlocated).toBe('virtual');
  });
});

describe('resolveArea radius', () => {
  beforeEach(() => regionReach.reach.mockClear());

  it('no distance: the area only, no outline is grown', async () => {
    const out = await run({});
    expect(out.area).toMatchObject({ distance: 0, radiusMatch: 'located' });
    expect(out.area?.reach).toBeUndefined();
    expect(out.resolved).toMatchObject({
      distance: 0,
      radius_match: 'located',
    });
    expect(regionReach.reach).not.toHaveBeenCalled();
  });

  it('distance grows every Region by that many miles', async () => {
    const out = await run({}, { region: ['county:1', 'zip:2'], distance: 10 });
    expect(regionReach.reach.mock.calls).toEqual([
      ['county:1', 10],
      ['zip:2', 10],
    ]);
    expect(out.area?.reach).toEqual([grown, grown]);
    expect(out.resolved?.distance).toBe(10);
  });

  it('radius_match: as sent, else the tenant default, else located', async () => {
    expect((await run({})).area?.radiusMatch).toBe('located');
    expect((await run({ radius_match: 'bogus' })).area?.radiusMatch).toBe(
      'located',
    );
    expect((await run({ radius_match: 'serving' })).area?.radiusMatch).toBe(
      'serving',
    );
    expect(
      (await run({ radius_match: 'serving' }, { radius_match: 'located' })).area
        ?.radiusMatch,
    ).toBe('located');
  });

  it('area_match is ignored', async () => {
    const a = await run({ area_match: 'located' }, { area_match: 'located' });
    const b = await run({});
    expect(a.area).toEqual(b.area);
  });

  it('more than 100 miles with a Region is a 400', async () => {
    await expect(run({}, { distance: 101 })).rejects.toThrow(/at most 100/);
    expect(regionReach.reach).not.toHaveBeenCalled();
  });
});

describe('resolveArea outlines', () => {
  beforeEach(() => outlineFor.mockClear());

  it('v2 with the flag loads outlines in regionIds order, null for a failed one', async () => {
    const out = await run(
      {},
      { region: ['county:1', 'zip:bad'] },
      { rankingVersion: 'v2', regionDistance: true },
    );
    expect(out.area?.outlines).toEqual([
      { ...regionOutline, id: 'county:1' },
      null,
    ]);
    expect(outlineFor.mock.calls).toEqual([['county:1'], ['zip:bad']]);
  });

  it('v1, v2 without the flag, and flag without v2 load none', async () => {
    for (const opts of [
      { rankingVersion: 'v1' as const, regionDistance: true },
      { rankingVersion: 'v2' as const },
      { rankingVersion: 'v2' as const, regionDistance: false },
      { regionDistance: true },
    ]) {
      expect((await run({}, {}, opts)).area?.outlines).toBeUndefined();
    }
    expect(outlineFor).not.toHaveBeenCalled();
  });
});

describe('resolveArea cores (ISS-2954)', () => {
  beforeEach(() => coreFor.mockClear());

  it('loads every Region core in regionIds order, v1 and v2, at any distance', async () => {
    for (const [opts, distance] of [
      [{ rankingVersion: 'v1' as const }, 0],
      [{ rankingVersion: 'v2' as const }, 10],
    ] as const) {
      coreFor.mockClear();
      const out = await run(
        {},
        { region: ['county:1', 'zip:bad'], distance },
        opts,
      );
      expect(out.area?.cores).toEqual([
        { ...regionCore, id: 'county:1' },
        null,
      ]);
      expect(coreFor.mock.calls).toEqual([['county:1'], ['zip:bad']]);
    }
  });

  it('no core for any Region: no cores, so every Region keeps its outline', async () => {
    const out = await run({}, { region: ['zip:bad1', 'zip:bad2'] });
    expect(out.area).toBeDefined();
    expect(out.area?.cores).toBeUndefined();
  });

  it('an unknown Region is a 400 before any core is loaded', async () => {
    regionService.getSummaries.mockRejectedValueOnce(
      new Error('Unknown region zip:00000'),
    );
    await expect(run({}, { region: ['zip:00000'] })).rejects.toThrow(
      /Unknown region/,
    );
    expect(coreFor).not.toHaveBeenCalled();
  });

  it('cores are not reported in resolved_location', async () => {
    const out = await run({});
    expect(out.resolved).not.toHaveProperty('cores');
  });
});
