jest.mock('@arcjet/nest', () => ({ ARCJET: 'ARCJET' }));
jest.mock('./answer-cache-key', () => ({
  answerCacheKey: () => 'one-key',
  listOrderCacheKey: () => 'one-list-key',
}));

import { Request } from 'express';
import { HeadersDto } from '../../common/dto/headers.dto';
import { isMarkedNotStorable } from '../../common/interceptors/cdn-cache-control.interceptor';
import {
  SPOKANE,
  TACOMA,
  typedUsedAnswer,
} from '../../common/testing/v2-old-answer';
import { V2SearchQueryDto } from './dto/v2-search-query.dto';
import { V2AnswerCache } from './v2-answer-cache';
import { V2SearchController } from './v2-search.controller';
import { V2SearchService } from './v2-search.service';

const headers = { 'x-tenant-id': 't', 'accept-language': 'en' } as HeadersDto;
const req = {
  tenantId: 't',
  headers: { 'accept-language': 'en' },
  query: {},
} as unknown as Request;

const build = () => {
  const stored = new Map<string, unknown>();
  const requestCache = {
    getMany: async (keys: string[]) => keys.map((key) => stored.get(key)),
    setMany: async (entries: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(entries)) {
        stored.set(key, JSON.parse(JSON.stringify(value)));
      }
    },
  };
  const regions = new Map<string, unknown>([
    [SPOKANE.id, SPOKANE],
    [TACOMA.id, TACOMA],
  ]);
  const findSummaries = jest.fn(
    async (ids: string[]) =>
      new Map(
        ids.filter((id) => regions.has(id)).map((id) => [id, regions.get(id)]),
      ),
  );
  const service = new V2SearchService(
    {} as never,
    {} as never,
    { getSearchConfig: async () => ({}) } as never,
    { findSummaries } as never,
    {} as never,
    {} as never,
    { get: () => undefined } as never,
    new V2AnswerCache(
      requestCache as never,
      { recordCacheAccess: jest.fn() } as never,
    ),
    {} as never,
    {} as never,
    {} as never,
  );
  const run = jest
    .spyOn(service as unknown as { run: () => Promise<unknown> }, 'run')
    .mockImplementation(async () => typedUsedAnswer());
  const controller = new V2SearchController(
    service,
    { recordSearchRequest: jest.fn() } as never,
    { recordV2: jest.fn() } as never,
  );
  const search = (over: Partial<V2SearchQueryDto>) =>
    controller.getResources(
      headers,
      Object.assign(new V2SearchQueryDto(), {
        query: 'food in Seattle',
        ...over,
      }),
      req,
    );
  return { search, run, findSummaries };
};

describe('location.selected is per request, typed comes with the cached answer', () => {
  it('two requests that share one cached answer each get their own selected place', async () => {
    const { search, run } = build();

    const a = await search({ region: [SPOKANE.id] });
    const b = await search({ region: [TACOMA.id] });
    const c = await search({ coords: [-120, 47] });
    const d = await search({});

    expect(run).toHaveBeenCalledTimes(1);
    expect(a.location.selected).toEqual([
      expect.objectContaining({ name: 'Spokane, WA', used: false }),
    ]);
    expect(b.location.selected).toEqual([
      expect.objectContaining({ name: 'Tacoma, WA', used: false }),
    ]);
    expect(c.location.selected).toEqual([
      { name: '', id: '', type: '', lat: 47, lng: -120, used: false },
    ]);
    expect(d.location.selected).toEqual([]);
    expect(a.location.typed).toEqual([
      expect.objectContaining({ name: 'Seattle, WA', used: true }),
    ]);
    for (const other of [b, c, d]) {
      expect(other.location.typed).toEqual(a.location.typed);
    }
  });

  it('a failed lookup still answers, with the id only, and is not storable', async () => {
    const { search, findSummaries } = build();
    findSummaries.mockRejectedValue(new Error('down'));

    const out = await search({ region: [SPOKANE.id] });

    expect(out.location.selected).toEqual([
      { name: '', id: SPOKANE.id, type: '', lat: null, lng: null, used: false },
    ]);
    expect(isMarkedNotStorable(out)).toBe(true);
  });
});
