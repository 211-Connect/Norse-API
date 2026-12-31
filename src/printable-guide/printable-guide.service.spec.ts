import { ConfigService } from '@nestjs/config';
import { TenantConfigService } from 'src/cms-config/tenant-config.service';
import { HeadersDto } from 'src/common/dto/headers.dto';
import { RegionService } from 'src/region/internal/region.service';
import { ResourceService } from 'src/resource/resource.service';
import { SearchService } from 'src/search/search.service';
import { TenantSearchService } from 'src/v2/search/tenant-search.service';
import { V2SearchService } from 'src/v2/search/v2-search.service';
import { GuidePreviewRequestDto } from './dto/guide-preview.request.dto';
import {
  PrintableGuideService,
  pickSectionIds,
} from './printable-guide.service';

describe('pickSectionIds', () => {
  it('keeps a duplicate only in the first section that has it', () => {
    expect(
      pickSectionIds(
        [
          { maxResources: 25, sourceIds: [['a', 'b']] },
          { maxResources: 25, sourceIds: [['b', 'c']] },
        ],
        true,
      ),
    ).toEqual([['a', 'b'], ['c']]);
  });

  it('keeps duplicates across sections when asked to', () => {
    expect(
      pickSectionIds(
        [
          { maxResources: 25, sourceIds: [['a', 'b']] },
          { maxResources: 25, sourceIds: [['b', 'c']] },
        ],
        false,
      ),
    ).toEqual([
      ['a', 'b'],
      ['b', 'c'],
    ]);
  });

  it('merges sources in order without repeats, then applies the limit', () => {
    expect(
      pickSectionIds(
        [
          {
            maxResources: 3,
            sourceIds: [
              ['a', 'b'],
              ['b', 'c', 'd'],
            ],
          },
        ],
        true,
      ),
    ).toEqual([['a', 'b', 'c']]);
  });

  it('applies the limit after removing duplicates', () => {
    expect(
      pickSectionIds(
        [
          { maxResources: 1, sourceIds: [['a']] },
          { maxResources: 2, sourceIds: [['a', 'b', 'c']] },
        ],
        true,
      ),
    ).toEqual([['a'], ['b', 'c']]);
  });

  it('frees only what a section kept, not what it cut', () => {
    expect(
      pickSectionIds(
        [
          { maxResources: 1, sourceIds: [['a', 'b']] },
          { maxResources: 5, sourceIds: [['b']] },
        ],
        true,
      ),
    ).toEqual([['a'], ['b']]);
  });
});

describe('PrintableGuideService.preview', () => {
  const hits = (ids: string[]) => ({
    search: { hits: { hits: ids.map((id) => ({ _id: id, _source: { id } })) } },
  });
  const headers = { 'x-tenant-id': 'tenant-1' } as unknown as HeadersDto;

  const make = (
    byQuery: Record<string, string[]>,
    { isV2 = false, flag }: { isV2?: boolean; flag?: string } = {},
  ) => {
    const searchResources = jest.fn(({ query }) =>
      Promise.resolve(hits(byQuery[query.query] ?? [])),
    );
    const searchV2 = jest.fn(({ query }) =>
      Promise.resolve(
        hits(byQuery[query.query || query.taxonomy.join(',')] ?? []),
      ),
    );
    const findManyByIds = jest.fn((ids: string[]) =>
      Promise.resolve({
        data: Object.fromEntries(
          ids.filter((id) => id !== 'gone').map((id) => [id, { _id: id }]),
        ),
        errors: [],
      }),
    );
    const getSummaries = jest.fn((ids: string[]) =>
      Promise.resolve(
        ids.map((id) => ({ id, centroid: { lat: 47.04, lng: -122.14 } })),
      ),
    );
    const service = new PrintableGuideService(
      new TenantSearchService(
        { searchResources } as unknown as SearchService,
        { search: searchV2 } as unknown as V2SearchService,
        {
          isV2Tenant: jest.fn().mockResolvedValue(isV2),
        } as unknown as TenantConfigService,
        { get: jest.fn(() => flag) } as unknown as ConfigService,
      ),
      { findManyByIds } as unknown as ResourceService,
      { getSummaries } as unknown as RegionService,
    );
    return {
      service,
      searchResources,
      searchV2,
      findManyByIds,
      getSummaries,
    };
  };

  const request = (
    overrides: Partial<GuidePreviewRequestDto> = {},
  ): GuidePreviewRequestDto =>
    ({
      region: 'county:53053',
      coords: { latitude: 47.25, longitude: -122.44 },
      removeDuplicates: true,
      sections: [
        {
          id: 's1',
          heading: 'Rent help',
          maxResources: 25,
          sources: [{ queryType: 'taxonomy', query: 'BH-3800.7000' }],
        },
        {
          id: 's2',
          heading: 'Utility bills',
          description: 'Help paying bills.',
          maxResources: 25,
          sources: [
            { queryType: 'taxonomy', query: 'BV-8900.9300' },
            { queryType: 'text', query: 'utility discounts' },
          ],
        },
      ],
      ...overrides,
    }) as GuidePreviewRequestDto;

  it('searches every source in the area and fills sections in order', async () => {
    const { service, searchResources, findManyByIds } = make({
      'BH-3800.7000': ['r1', 'r2'],
      'BV-8900.9300': ['r2', 'r3'],
      'utility discounts': ['r4', 'gone'],
    });

    const response = await service.preview(
      request(),
      'tenant-1',
      'es',
      headers,
      'list',
    );

    expect(searchResources).toHaveBeenCalledTimes(3);
    const first = searchResources.mock.calls[0][0];
    expect(first.query).toMatchObject({
      query: 'BH-3800.7000',
      query_type: 'taxonomy',
      region: ['county:53053'],
      coords: [-122.44, 47.25],
      sort: 'distance',
      limit: 50,
    });
    expect(first.headers).toMatchObject({
      'x-tenant-id': 'tenant-1',
      'accept-language': 'es',
    });
    expect(findManyByIds).toHaveBeenCalledTimes(1);
    expect(findManyByIds).toHaveBeenCalledWith(
      ['r1', 'r2', 'r3', 'r4', 'gone'],
      expect.objectContaining({ view: 'list' }),
    );
    expect(response.locale).toBe('es');
    expect(response.sections.map((s) => s.resources.map((r) => r.id))).toEqual([
      ['r1', 'r2'],
      ['r3', 'r4'],
    ]);
    expect(response.sections[1]).toMatchObject({
      id: 's2',
      heading: 'Utility bills',
      description: 'Help paying bills.',
    });
  });

  it('gives the slot of a hit that fails to load to the next hit', async () => {
    const { service, findManyByIds } = make({
      'BH-3800.7000': ['r1', 'gone', 'r2', 'r3'],
    });
    const response = await service.preview(
      request({
        sections: [
          {
            id: 's1',
            heading: 'Rent help',
            maxResources: 2,
            sources: [{ queryType: 'taxonomy', query: 'BH-3800.7000' }],
          },
        ],
      }),
      'tenant-1',
      'en',
      headers,
    );
    expect(response.sections[0].resources.map((r) => r.id)).toEqual([
      'r1',
      'r2',
    ]);
    expect(findManyByIds).toHaveBeenCalledTimes(2);
    expect(findManyByIds.mock.calls[1][0]).toEqual(['r2']);
  });

  it("lists nearest the area's centroid when no point is sent", async () => {
    const { service, searchResources, getSummaries } = make({});
    await service.preview(
      request({ coords: undefined }),
      'tenant-1',
      'en',
      headers,
    );
    expect(getSummaries).toHaveBeenCalledWith(['county:53053']);
    expect(searchResources.mock.calls[0][0].query).toMatchObject({
      region: ['county:53053'],
      coords: [-122.14, 47.04],
      sort: 'distance',
    });
  });

  it('keeps relevance order when the area has no centroid', async () => {
    const { service, searchResources, getSummaries } = make({});
    getSummaries.mockRejectedValueOnce(new Error('index down'));
    await service.preview(
      request({ coords: undefined }),
      'tenant-1',
      'en',
      headers,
    );
    const { query } = searchResources.mock.calls[0][0];
    expect(query.coords).toBeUndefined();
    expect(query.sort).toBe('relevance');
  });

  it('searches a radius only without a region', async () => {
    const { service, searchResources } = make({});
    await service.preview(
      request({ region: undefined, distance: 10 }),
      'tenant-1',
      undefined,
      headers,
    );
    expect(searchResources.mock.calls[0][0].query).toMatchObject({
      distance: 10,
    });
    expect(searchResources.mock.calls[0][0].query.region).toBeUndefined();
  });

  it('loads nothing when no source finds anything', async () => {
    const { service, findManyByIds } = make({});
    const response = await service.preview(
      request(),
      'tenant-1',
      'en',
      headers,
    );
    expect(findManyByIds).not.toHaveBeenCalled();
    expect(response.sections.every((s) => s.resources.length === 0)).toBe(true);
  });

  describe('on a v2 tenant', () => {
    const v2 = { isV2: true, flag: 'true' };

    it('searches v2 in the area, nearest first, one entry per site', async () => {
      const { service, searchResources, searchV2 } = make(
        {
          'BH-3800.7000': ['r1', 'r2'],
          'BV-8900.9300': ['r2', 'r3'],
          'utility discounts': ['r4'],
        },
        v2,
      );

      const response = await service.preview(
        request(),
        'tenant-1',
        'es',
        headers,
      );

      expect(searchResources).not.toHaveBeenCalled();
      expect(searchV2).toHaveBeenCalledTimes(3);
      const shared = {
        region: ['county:53053'],
        coords: [-122.44, 47.25],
        sort: 'distance',
        limit: 50,
        clarify: 'never',
        group_by: 'location',
        town: 'off',
      };
      expect(searchV2.mock.calls[0][0].query).toMatchObject({
        ...shared,
        query: '',
        taxonomy: ['BH-3800.7000'],
      });
      expect(searchV2.mock.calls[2][0].query).toMatchObject({
        ...shared,
        query: 'utility discounts',
        taxonomy: [],
      });
      expect(searchV2.mock.calls[0][0].headers).toMatchObject({
        'x-tenant-id': 'tenant-1',
        'accept-language': 'es',
      });
      expect(
        response.sections.map((s) => s.resources.map((r) => r.id)),
      ).toEqual([
        ['r1', 'r2'],
        ['r3', 'r4'],
      ]);
    });

    it.each([
      ['V2_SEARCH_ENABLED is unset', { isV2: true, flag: undefined }],
      ['the tenant is not v2', { isV2: false, flag: 'true' }],
    ])('stays on v1 when %s', async (_name, options) => {
      const { service, searchResources, searchV2 } = make({}, options);
      await service.preview(request(), 'tenant-1', 'en', headers);
      expect(searchV2).not.toHaveBeenCalled();
      const { query } = searchResources.mock.calls[0][0];
      expect(query).not.toHaveProperty('town');
      expect(query).not.toHaveProperty('group_by');
    });
  });
});
