// `@arcjet/nest` ships ESM only; the guard decorator only needs the token.
jest.mock('@arcjet/nest', () => ({ ARCJET: 'ARCJET' }));

import { Request } from 'express';
import { HeadersDto } from 'src/common/dto/headers.dto';
import { V2SearchController } from './v2-search.controller';
import { V2SearchQueryDto } from './dto/v2-search-query.dto';
import { V2SearchService } from './v2-search.service';
import { UsageMetricsService } from 'src/metrics/usage-metrics.service';
import { CDN_CACHE_TTL_KEY } from 'src/common/interceptors/cdn-cache-control.interceptor';
import { SearchEventService } from 'src/analytics/v2/events/search-event.service';
import type { RankTrace } from '../../search/internal/ranking/rank-trace';

const headers = { 'x-tenant-id': 't', 'accept-language': 'en' } as HeadersDto;
const req = {
  tenantId: 't',
  headers: { 'accept-language': 'en' },
} as unknown as Request;

const answer = (total = 3) => ({
  search: {
    took: 1,
    timed_out: false,
    _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
    hits: { total, hits: [] },
  },
  intent: {
    query: null,
    needs: [],
    urgency: { value: 'U-3', source: 'default', state: 'ask' },
  },
  clarification: { rules_version: 'r', questions: [] },
});

describe('V2SearchController', () => {
  it('declares a 30 minute CDN TTL (s-maxage=1800) on GET', () => {
    const ttl = Reflect.getMetadata(
      CDN_CACHE_TTL_KEY,
      V2SearchController.prototype.getResources,
    );
    expect(ttl).toBe(1800);
  });

  const selectedRegions = async () => ({
    regions: new Map(),
    lookupFailed: false,
  });

  const build = (search: jest.Mock) => {
    const recordSearchRequest = jest.fn();
    const recordV2 = jest.fn();
    const controller = new V2SearchController(
      { search, selectedRegions } as unknown as V2SearchService,
      { recordSearchRequest } as unknown as UsageMetricsService,
      { recordV2 } as unknown as SearchEventService,
    );
    return { controller, recordSearchRequest, recordV2 };
  };

  it('delegates to the service and records one v2 usage metric', async () => {
    const response = answer(3);
    const search = jest.fn().mockResolvedValue(response);
    const { controller, recordSearchRequest } = build(search);
    const query = new V2SearchQueryDto();

    await expect(
      controller.getResources(headers, query, req),
    ).resolves.toMatchObject({ total_items: 3, results: [] });
    expect(search).toHaveBeenCalledWith({
      headers,
      query,
    });
    expect(recordSearchRequest).toHaveBeenCalledTimes(1);
    expect(recordSearchRequest).toHaveBeenCalledWith(
      { tenantId: 't', acceptLanguage: 'en' },
      'v2',
      'results',
    );
  });

  it('passes the sent region and coords to the location block on GET', async () => {
    const { controller } = build(jest.fn().mockResolvedValue(answer(1)));
    const query = Object.assign(new V2SearchQueryDto(), {
      region: ['place:1'],
      coords: [-88.1, 41.8],
    });
    const out = await controller.getResources(headers, query, req);
    expect(out.location.selected).toEqual([
      expect.objectContaining({ id: 'place:1', used: true }),
    ]);
  });

  it('writes one search event with the query and the response', async () => {
    const response = answer(1);
    const { controller, recordV2 } = build(
      jest.fn().mockResolvedValue(response),
    );
    const query = new V2SearchQueryDto();

    await controller.getResources(headers, query, req);

    expect(recordV2).toHaveBeenCalledTimes(1);
    expect(recordV2).toHaveBeenCalledWith(req, {
      acceptLanguage: 'en',
      query,
      response,
      startedAt: expect.any(Number),
    });
  });

  it('writes no search event when the search fails', async () => {
    const { controller, recordV2 } = build(
      jest.fn().mockRejectedValue(new Error('boom')),
    );

    await expect(
      controller.getResources(headers, new V2SearchQueryDto(), req),
    ).rejects.toThrow('boom');
    expect(recordV2).not.toHaveBeenCalled();
  });

  it('records zero_results for an empty hit list', async () => {
    const { controller, recordSearchRequest } = build(
      jest.fn().mockResolvedValue(answer(0)),
    );
    await controller.getResources(headers, new V2SearchQueryDto(), req);
    expect(recordSearchRequest.mock.calls[0][2]).toBe('zero_results');
  });

  it('records error once and rethrows when the service fails', async () => {
    const boom = new Error('boom');
    const { controller, recordSearchRequest } = build(
      jest.fn().mockRejectedValue(boom),
    );
    await expect(
      controller.getResources(headers, new V2SearchQueryDto(), req),
    ).rejects.toBe(boom);
    expect(recordSearchRequest).toHaveBeenCalledTimes(1);
    expect(recordSearchRequest.mock.calls[0][2]).toBe('error');
  });

  describe('debug', () => {
    const withDebug = (value?: 'true' | 'false') =>
      Object.assign(new V2SearchQueryDto(), value && { debug: value });

    it.each([
      ['GET', undefined, false],
      ['GET', 'false', false],
      ['GET', 'true', true],
    ] as const)(
      '%s with debug=%s gives a debug block: %s',
      async (_m, value, shown) => {
        const { controller } = build(jest.fn().mockResolvedValue(answer()));
        const out = await controller.getResources(
          headers,
          withDebug(value),
          req,
        );
        expect('debug' in out).toBe(shown);
      },
    );

    it('POST gives the debug block only with debug=true', async () => {
      const postReq = {
        tenantId: 't',
        headers: { 'content-type': 'application/json' },
      } as unknown as Request;
      const { controller } = build(jest.fn().mockResolvedValue(answer()));
      const call = (value?: 'true') =>
        controller.getResourcesPost(
          headers,
          withDebug(value),
          {} as never,
          postReq,
        );
      expect('debug' in (await call())).toBe(false);
      expect('debug' in (await call('true'))).toBe(true);
    });

    describe('ranking trace', () => {
      const deployment = process.env.DEPLOYMENT_ENVIRONMENT;
      afterEach(() => {
        process.env.DEPLOYMENT_ENVIRONMENT = deployment;
      });
      const hit = { _id: 'd1', _index: 'i', _source: { id: 'd1' } };
      const oneHit = () => {
        const full = answer(1);
        return {
          ...full,
          search: { ...full.search, hits: { total: 1, hits: [hit] } },
        };
      };
      const ask = async (environment: string, value?: 'true') => {
        process.env.DEPLOYMENT_ENVIRONMENT = environment;
        const search = jest.fn(
          async ({ rankTrace }: { rankTrace?: RankTrace }) => {
            rankTrace?.fuse([{ name: 'keyword', ids: ['d1'], weight: 1 }]);
            return oneHit();
          },
        );
        const { controller } = build(search);
        const out = await controller.getResources(
          headers,
          withDebug(value),
          req,
        );
        return { out, search };
      };

      it('gives the parts of each result on the dev deployment', async () => {
        const { out } = await ask('dev', 'true');

        expect(out.debug?.lists).toEqual([
          { name: 'keyword', state: 'ok', weight: 1 },
        ]);
        expect(out.debug?.hits[0]).toMatchObject({
          id: 'd1',
          points: 1 / 61,
          points_place: 1,
          placed_by: 'points',
          lists: { keyword: { rank: 1, of: 1, points: 1 / 61 } },
        });
      });

      it('asks for no trace without debug=true', async () => {
        const { search } = await ask('dev');

        expect(search.mock.calls[0][0].rankTrace).toBeUndefined();
      });

      it('leaves the debug answer as before outside dev', async () => {
        const { out, search } = await ask('production', 'true');

        expect(search.mock.calls[0][0].rankTrace).toBeUndefined();
        expect(out.debug).not.toHaveProperty('lists');
        expect(Object.keys(out.debug!.hits[0])).toEqual([
          'id',
          'index',
          'score',
          'sort',
        ]);
      });
    });

    it('keeps debug out of the query the service and the cache key see', async () => {
      const search = jest.fn().mockResolvedValue(answer());
      const { controller, recordV2 } = build(search);
      await controller.getResources(headers, withDebug('true'), req);
      expect(search.mock.calls[0][0].query).not.toHaveProperty('debug');
      expect(recordV2.mock.calls[0][1].query).not.toHaveProperty('debug');
    });
  });

  describe('getResourcesPost', () => {
    const postReq = {
      tenantId: 't',
      headers: { 'accept-language': 'en', 'content-type': 'application/json' },
    } as unknown as Request;
    const body = { geometry: { type: 'Point', coordinates: [1, 2] } };

    it('delegates with the body and records one v2 usage metric', async () => {
      const response = answer(3);
      const search = jest.fn().mockResolvedValue(response);
      const { controller, recordSearchRequest } = build(search);
      const query = new V2SearchQueryDto();

      await expect(
        controller.getResourcesPost(headers, query, body as never, postReq),
      ).resolves.toMatchObject({ total_items: 3, results: [] });
      expect(search).toHaveBeenCalledWith({
        headers,
        query,
        body,
      });
      expect(recordSearchRequest).toHaveBeenCalledTimes(1);
      expect(recordSearchRequest).toHaveBeenCalledWith(
        { tenantId: 't', acceptLanguage: 'en' },
        'v2',
        'results',
      );
    });

    it('rejects a non-JSON content type with 400 and calls nothing', async () => {
      const search = jest.fn();
      const { controller, recordSearchRequest } = build(search);
      const badReq = {
        tenantId: 't',
        headers: { 'content-type': 'text/plain' },
      } as unknown as Request;
      await expect(
        controller.getResourcesPost(
          headers,
          new V2SearchQueryDto(),
          body as never,
          badReq,
        ),
      ).rejects.toThrow('Content-Type must be application/json');
      expect(search).not.toHaveBeenCalled();
      expect(recordSearchRequest).not.toHaveBeenCalled();
    });
  });

  describe('getPins', () => {
    it('delegates to the service pins method', async () => {
      const pins = { total: 0, truncated: false, pins: [] };
      const search = jest.fn();
      const pinsFn = jest.fn().mockResolvedValue(pins);
      const controller = new V2SearchController(
        { search, pins: pinsFn } as unknown as V2SearchService,
        {} as unknown as UsageMetricsService,
        {} as unknown as SearchEventService,
      );
      const query = new V2SearchQueryDto();

      await expect(controller.getPins(headers, query)).resolves.toBe(pins);
      expect(pinsFn).toHaveBeenCalledWith({ headers, query });
      expect(search).not.toHaveBeenCalled();
    });
  });
});
