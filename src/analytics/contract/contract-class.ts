import { ResourceFetchEventDto } from './dto/resource-fetch-event.dto';
import {
  SearchFromApiEventDto,
  SearchFromCacheEventDto,
} from './dto/search-event.dto';

export type AnalyticsEventClass =
  | typeof SearchFromApiEventDto
  | typeof SearchFromCacheEventDto
  | typeof ResourceFetchEventDto;

/**
 * The contract class an unknown payload is checked against: by `event`, and
 * for `search` by `servedFrom`. null when no class matches (an unknown event
 * name, or a search with a missing or unknown `servedFrom`).
 */
export function contractClassFor(
  payload: Record<string, unknown>,
): AnalyticsEventClass | null {
  switch (payload.event) {
    case 'resource_fetch':
      return ResourceFetchEventDto;
    case 'search':
      if (payload.servedFrom === 'norse_api') return SearchFromApiEventDto;
      if (payload.servedFrom === 'norse_cache') return SearchFromCacheEventDto;
      return null;
    default:
      return null;
  }
}
