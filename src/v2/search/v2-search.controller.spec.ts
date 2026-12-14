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

const headers = { 'x-tenant-id': 't', 'accept-language': 'en' } as HeadersDto;
const req = {
  tenantId: 't',
  headers: { 'accept-language': 'en' },
} as unknown as Request;

describe('V2SearchController', () => {
  it('declares a 30 minute CDN TTL (s-maxage=1800) on GET', () => {
    const ttl = Reflect.getMetadata(
      CDN_CACHE_TTL_KEY,
      V2SearchController.prototype.getResources,
    );
    expect(ttl).toBe(1800);
  });

  const build = (search: jest.Mock) => {
    const recordSearchRequest = jest.fn();
    const recordV2 = jest.fn();
    const controller = new V2SearchController(
      { search } as unknown as V2SearchService,
      { recordSearchRequest } as unknown as UsageMetricsService,
      { recordV2 } as unknown as SearchEventService,
    );
    return { controller, recordSearchRequest, recordV2 };
  };

  it('delegates to the service and records one v2 usage metric', async () => {
    const response = { search: { hits: { total: 3, hits: [] } } };
    const search = jest.fn().mockResolvedValue(response);
    const { controller, recordSearchRequest } = build(search);
    const query = new V2SearchQueryDto();

    await expect(controller.getResources(headers, query, req)).resolves.toBe(
      response,
    );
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

  it('writes one search event with the query and the response', async () => {
    const response = { search: { hits: { total: 1, hits: [] } } };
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
      jest.fn().mockResolvedValue({ search: { hits: { total: 0, hits: [] } } }),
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

  describe('getResourcesPost', () => {
    const postReq = {
      tenantId: 't',
      headers: { 'accept-language': 'en', 'content-type': 'application/json' },
    } as unknown as Request;
    const body = { geometry: { type: 'Point', coordinates: [1, 2] } };

    it('delegates with the body and records one v2 usage metric', async () => {
      const response = { search: { hits: { total: 3, hits: [] } } };
      const search = jest.fn().mockResolvedValue(response);
      const { controller, recordSearchRequest } = build(search);
      const query = new V2SearchQueryDto();

      await expect(
        controller.getResourcesPost(headers, query, body as never, postReq),
      ).resolves.toBe(response);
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
