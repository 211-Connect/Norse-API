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
    const stored = { type: 'Polygon', coordinates: [] };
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
});
