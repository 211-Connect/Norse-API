import { ConfigService } from '@nestjs/config';
import { TenantConfigService } from '../../cms-config/tenant-config.service';
import { HeadersDto } from '../../common/dto/headers.dto';
import { SearchService } from '../../search/search.service';
import { TenantSearchService } from './tenant-search.service';
import { V2SearchService } from './v2-search.service';

const build = () => {
  const search = jest.fn().mockResolvedValue({});
  const service = new TenantSearchService(
    {} as SearchService,
    { search } as unknown as V2SearchService,
    { isV2Tenant: async () => true } as unknown as TenantConfigService,
    { get: () => 'true' } as unknown as ConfigService,
  );
  const queryFor = async (params: Record<string, unknown>) => {
    await service.search({ tenantId: 't', headers: {} as HeadersDto, params });
    return search.mock.calls[0][0].query;
  };
  return { queryFor };
};

describe('TenantSearchService on a v2 tenant', () => {
  it.each([
    ['a number pair', [-122.44, 47.25]],
    ['a saved string', '-122.44,47.25'],
  ])('keeps the search point sent as %s', async (_name, coords) => {
    const query = await build().queryFor({ query: 'food', coords });
    expect(query).toMatchObject({
      coords: [-122.44, 47.25],
      lat: 47.25,
      lng: -122.44,
      clarify: 'never',
    });
  });

  it("keeps the source's own lat and lng over default coords", async () => {
    const query = await build().queryFor({
      query: 'food',
      lat: '47.6',
      lng: '-122.3',
      coords: [-122.44, 47.25],
    });
    expect(query.coords).toEqual([-122.3, 47.6]);
  });

  it.each([null, undefined, '', '-122.4,47.2,0', ['-122.4', '47.2']])(
    'coords %p is no point',
    async (coords) => {
      const query = await build().queryFor({ query: 'food', coords });
      expect(query.coords).toBeUndefined();
    },
  );

  it('reads the other old names of saved params', async () => {
    const query = await build().queryFor({
      query: 'food',
      passed_needs: 'N-FOD-01',
    });
    expect(query.not_needed).toEqual(['N-FOD-01']);
  });
});
