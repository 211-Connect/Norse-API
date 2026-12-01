import { createHash } from 'crypto';
import { HeadersDto } from '../../common/dto/headers.dto';
import { SearchResourcesBodyDto } from '../../search/dto/search-body.dto';
import { RULES_VERSION } from '../rules';
import { V2SearchQueryDto } from './dto/v2-search-query.dto';

export const ANSWER_CACHE_KEY_VERSION = 1;

export interface AnswerCacheRequest {
  headers: HeadersDto;
  query: V2SearchQueryDto;
  body?: SearchResourcesBodyDto;
  ruleV1: boolean;
}

const sortedKeys = (_key: string, value: unknown): unknown =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)),
      )
    : value;

/**
 * answer:v2:{tenant}:{sha256 of the whole validated request}
 *
 * Every query and body field goes in, so a new parameter is part of the key
 * without a change here. The text is not normalized: the answer echoes it.
 * Hashed: keys never hold search text or coordinates.
 */
export const answerCacheKey = ({
  headers,
  query,
  body,
  ruleV1,
}: AnswerCacheRequest): string => {
  const request = JSON.stringify(
    {
      keyVersion: ANSWER_CACHE_KEY_VERSION,
      rulesVersion: RULES_VERSION,
      ruleV1,
      locale: headers['accept-language'],
      query,
      body,
    },
    sortedKeys,
  );
  const hash = createHash('sha256').update(request).digest('hex');
  return `answer:v2:${headers['x-tenant-id']}:${hash}`;
};
