import { runTrackingDegraded } from '../../common/degraded/degraded-scope';
import { RegionReachService } from './region-reach.service';

const outline = {
  type: 'Polygon',
  coordinates: [
    [
      [-120.4, 46.3],
      [-120.2, 46.3],
      [-120.2, 46.5],
      [-120.4, 46.5],
      [-120.4, 46.3],
    ],
  ],
};

const build = (opts: { get?: jest.Mock; stored?: unknown } = {}) => {
  const get =
    opts.get ??
    jest.fn(async (id: string) => ({ id, geometry: outline }) as any);
  const cache = {
    get: jest.fn(async () => opts.stored),
    set: jest.fn(async () => undefined),
  };
  const service = new RegionReachService({ get } as any, cache as any);
  return { service, get, cache };
};

// Each test uses its own Region id: the memory cache is shared per process.
describe('RegionReachService', () => {
  it('builds once, then serves from memory', async () => {
    const { service, get, cache } = build();
    const [a, b] = await Promise.all([
      service.reach('zip:00001', 10),
      service.reach('zip:00001', 10),
    ]);
    const c = await service.reach('zip:00001', 10);
    expect(a?.type).toBe('Polygon');
    expect(b).toBe(a);
    expect(c).toBe(a);
    expect(get).toHaveBeenCalledTimes(1);
    expect(cache.set).toHaveBeenCalledWith(
      'region_reach:v1:zip:00001:10',
      a,
      expect.any(Number),
    );
  });

  it('reads a shape built by another instance from Redis', async () => {
    const stored = { ...outline };
    const { service, get } = build({ stored });
    expect(await service.reach('zip:00002', 10)).toBe(stored);
    expect(get).not.toHaveBeenCalled();
  });

  it('0 miles: no shape and no lookup', async () => {
    const { service, get } = build();
    expect(await service.reach('zip:00003', 0)).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it('a Region that cannot be loaded or grown gives null, never throws', async () => {
    const failing = build({
      get: jest.fn(async () => {
        throw new Error('ES down');
      }),
    });
    expect(await failing.service.reach('zip:00004', 10)).toBeNull();

    const pointOnly = build({
      get: jest.fn(async () => ({ geometry: { type: 'Point' } })),
    });
    expect(await pointOnly.service.reach('zip:00005', 10)).toBeNull();
  });

  it('getWithReach adds the grown outline to the Region', async () => {
    const { service } = build();
    const plain = await service.getWithReach('zip:00006');
    expect(plain).not.toHaveProperty('reach_geometry');
    const grown = await service.getWithReach('zip:00006', 5);
    expect(grown.distance).toBe(5);
    expect(grown.reach_geometry).toMatchObject({ type: 'Polygon' });
  });

  it('outline builds once, then serves from memory', async () => {
    const { service, get, cache } = build();
    const [a, b] = await Promise.all([
      service.outline('zip:00007'),
      service.outline('zip:00007'),
    ]);
    expect(a).toBe(outline);
    expect(b).toBe(a);
    expect(await service.outline('zip:00007')).toBe(a);
    expect(get).toHaveBeenCalledTimes(1);
    expect(cache.set).toHaveBeenCalledWith(
      'region_outline:v1:zip:00007',
      outline,
      expect.any(Number),
    );
  });

  it('outline reads Redis first and is null when the Region fails', async () => {
    const stored = { ...outline };
    const cached = build({ stored });
    expect(await cached.service.outline('zip:00008')).toBe(stored);
    expect(cached.get).not.toHaveBeenCalled();

    const failing = build({
      get: jest.fn(async () => {
        throw new Error('ES down');
      }),
    });
    expect(await failing.service.outline('zip:00009')).toBeNull();
  });

  it.each([
    ['no geometry', {}],
    ['an empty Polygon', { type: 'Polygon', coordinates: [] }],
    ['a Point', { type: 'Point', coordinates: [-120.3, 46.4] }],
    [
      'a ring of one point',
      { type: 'Polygon', coordinates: [[[-120.3, 46.4]]] },
    ],
  ])(
    'a Region with %s has no outline and nothing is cached',
    async (_, geometry) => {
      const id = `zip:empty-${JSON.stringify(geometry).length}`;
      const { service, cache } = build({
        get: jest.fn(async () => ({ id, geometry })),
      });
      expect(await service.outline(id)).toBeNull();
      expect(cache.set).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['no points', { type: 'Polygon', coordinates: [] }],
    ['no coordinates', { type: 'MultiPolygon' }],
    ['a null polygon', { type: 'MultiPolygon', coordinates: [null] }],
    ['null coordinates', { type: 'Polygon', coordinates: null }],
  ])('a shape in Redis with %s is not read', async (_, stored) => {
    const id = `zip:bad-${JSON.stringify(stored).length}`;
    const { service, get } = build({ stored });
    expect(await service.outline(id)).toBe(outline);
    expect(await service.reach(id, 10)).toMatchObject({ type: 'Polygon' });
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('a failed outline read marks the search degraded; a missing outline does not', async () => {
    const failing = build({
      get: jest.fn(async () => {
        throw new Error('ES down');
      }),
    });
    const failed = await runTrackingDegraded(() =>
      Promise.all([
        failing.service.outline('zip:00011'),
        failing.service.outline('zip:00011'),
      ]),
    );
    expect(failed).toEqual({
      result: [null, null],
      degraded: true,
      listComplete: false,
    });

    const joined = await Promise.all([
      runTrackingDegraded(() => failing.service.outline('zip:00012')),
      runTrackingDegraded(() => failing.service.outline('zip:00012')),
    ]);
    expect(joined.map((r) => r.degraded)).toEqual([true, true]);

    const missing = build({
      get: jest.fn(async (id: string) => ({ id, geometry: {} })),
    });
    expect(
      await runTrackingDegraded(() => missing.service.outline('zip:00013')),
    ).toEqual({ result: null, degraded: false, listComplete: true });
  });

  describe('core (ISS-2954)', () => {
    it('builds once, then serves from memory and stores it in Redis', async () => {
      const { service, get, cache } = build();
      const [a, b] = await Promise.all([
        service.core('county:90001'),
        service.core('county:90001'),
      ]);
      const c = await service.core('county:90001');
      expect(a?.type).toBe('Polygon');
      expect(b).toBe(a);
      expect(c).toBe(a);
      expect(get).toHaveBeenCalledTimes(1);
      expect(cache.set).toHaveBeenCalledWith(
        'region_core:v1:750:county:90001',
        a,
        expect.any(Number),
      );
    });

    it('reads a core built by another instance from Redis', async () => {
      const stored = { ...outline };
      const { service, get, cache } = build({ stored });
      expect(await service.core('county:90002')).toBe(stored);
      expect(cache.get).toHaveBeenCalledWith('region_core:v1:750:county:90002');
      expect(get).not.toHaveBeenCalled();
    });

    it('a Region that cannot be loaded gives null, never throws, and is retried', async () => {
      const get = jest.fn(async () => {
        throw new Error('es down');
      });
      const { service } = build({ get });
      expect(await service.core('county:90003')).toBeNull();
      expect(await service.core('county:90003')).toBeNull();
      expect(get).toHaveBeenCalledTimes(2);
    });

    it('a Region without an outline is remembered as null', async () => {
      const get = jest.fn(
        async (id: string) => ({ id, geometry: null }) as any,
      );
      const { service, cache } = build({ get });
      expect(await service.core('county:90004')).toBeNull();
      expect(await service.core('county:90004')).toBeNull();
      expect(get).toHaveBeenCalledTimes(1);
      expect(cache.set).not.toHaveBeenCalled();
    });
  });

  describe('a failed Region read', () => {
    const failing = () =>
      build({
        get: jest.fn(async () => {
          throw new Error('ES down');
        }),
      }).service;

    it.each([
      ['reach', (s: RegionReachService) => s.reach('zip:00101', 10)],
      ['core', (s: RegionReachService) => s.core('zip:00102')],
      ['outline', (s: RegionReachService) => s.outline('zip:00103')],
    ])('%s marks the answer degraded', async (_name, read) => {
      const { result, degraded } = await runTrackingDegraded(() =>
        read(failing()),
      );
      expect(result).toBeNull();
      expect(degraded).toBe(true);
    });

    it.each([
      ['reach', (s: RegionReachService) => s.reach('zip:00104', 10)],
      ['core', (s: RegionReachService) => s.core('zip:00105')],
    ])('%s marks every request that shares the read', async (_name, read) => {
      const service = failing();
      const answers = await Promise.all([
        runTrackingDegraded(() => read(service)),
        runTrackingDegraded(() => read(service)),
      ]);
      expect(answers.map((a) => a.degraded)).toEqual([true, true]);
    });

    it('a read that succeeds leaves the answer complete', async () => {
      const { service } = build();
      const { degraded } = await runTrackingDegraded(() =>
        Promise.all([
          service.reach('zip:00106', 10),
          service.core('zip:00106'),
          service.outline('zip:00106'),
        ]),
      );
      expect(degraded).toBe(false);
    });
  });
});
