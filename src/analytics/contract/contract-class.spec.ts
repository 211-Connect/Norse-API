import { contractClassFor } from './contract-class';
import { ResourceFetchEventDto } from './dto/resource-fetch-event.dto';
import {
  SearchFromApiEventDto,
  SearchFromCacheEventDto,
} from './dto/search-event.dto';

describe('contractClassFor', () => {
  it('picks the class by event and, for search, by servedFrom', () => {
    expect(contractClassFor({ event: 'resource_fetch' })).toBe(
      ResourceFetchEventDto,
    );
    expect(contractClassFor({ event: 'search', servedFrom: 'norse_api' })).toBe(
      SearchFromApiEventDto,
    );
    expect(
      contractClassFor({ event: 'search', servedFrom: 'norse_cache' }),
    ).toBe(SearchFromCacheEventDto);
  });

  it('returns null for an unknown event or servedFrom', () => {
    expect(contractClassFor({ event: 'resource_viewed' })).toBeNull();
    expect(contractClassFor({})).toBeNull();
    expect(contractClassFor({ event: 'search' })).toBeNull();
    expect(
      contractClassFor({ event: 'search', servedFrom: 'browser' }),
    ).toBeNull();
  });
});
