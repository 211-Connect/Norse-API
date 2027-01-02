import type { RankTrace } from '../../search/internal/ranking/rank-trace';
import type { SearchConfigCache } from 'src/cms-config/types/search-config-cache';
import type { HeadersDto } from 'src/common/dto/headers.dto';
import type { SearchResourcesBodyDto } from 'src/search/dto/search-body.dto';
import type { V2SearchQueryDto } from './dto/v2-search-query.dto';
import type { SavedList } from './v2-answer-cache';

/** One v2 request with what is read for it first: the tenant settings and the list saved for it. */
export type V2Request = {
  headers: HeadersDto;
  dto: V2SearchQueryDto;
  body?: SearchResourcesBodyDto;
  settings: SearchConfigCache;
  savedList?: SavedList;
  rankTrace?: RankTrace;
};

export const languageOf = ({ headers }: Pick<V2Request, 'headers'>): string =>
  headers['accept-language'] || 'en';
