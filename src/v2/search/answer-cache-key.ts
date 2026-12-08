import { createHash } from 'crypto';
import { HeadersDto } from '../../common/dto/headers.dto';
import { SearchResourcesBodyDto } from '../../search/dto/search-body.dto';
import { RULES_VERSION } from '../rules';
import { V2SearchQueryDto } from './dto/v2-search-query.dto';

export const ANSWER_CACHE_KEY_VERSION = 3;

export interface AnswerCacheRequest {
  headers: HeadersDto;
  query: V2SearchQueryDto;
  body?: SearchResourcesBodyDto;
  cutoffWindow: boolean;
  town?: string;
  crisisPinsOnlyOnKeywordHit?: boolean;
}

const sortedKeys = (_key: string, value: unknown): unknown =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)),
      )
    : value;

export const answerCacheKey = ({
  headers,
  query,
  body,
  cutoffWindow,
  town,
  crisisPinsOnlyOnKeywordHit,
}: AnswerCacheRequest): string => {
  const request = JSON.stringify(
    {
      keyVersion: ANSWER_CACHE_KEY_VERSION,
      rulesVersion: RULES_VERSION,
      cutoffWindow,
      locale: headers['accept-language'],
      query,
      body,
      ...(town !== undefined && { town }),
      ...(crisisPinsOnlyOnKeywordHit && { crisisPinsOnlyOnKeywordHit }),
    },
    sortedKeys,
  );
  const hash = createHash('sha256').update(request).digest('hex');
  return `answer:v2:${headers['x-tenant-id']}:${hash}`;
};
