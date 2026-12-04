import { createHash } from 'crypto';
import { HeadersDto } from '../../common/dto/headers.dto';
import { SearchResourcesBodyDto } from '../../search/dto/search-body.dto';
import tree from '../../search/internal/eligibility-tree.json';
import { RULES_VERSION } from '../rules';
import { CUTOFFS, ELIGIBILITY_DEMOTE } from '../rules/config';
import { PARENT_CREDIT, SIBLING_CREDIT } from '../rules/eligibility-settings';
import { V2SearchQueryDto } from './dto/v2-search-query.dto';

export const ANSWER_CACHE_KEY_VERSION = 4;

export interface AnswerCacheRequest {
  headers: HeadersDto;
  query: V2SearchQueryDto;
  body?: SearchResourcesBodyDto;
  cutoffWindow: boolean;
}

const sortedKeys = (_key: string, value: unknown): unknown =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)),
      )
    : value;

export const eligibilityDemoteDigest = (): string => {
  const { fallback, byCode } = CUTOFFS.eligibility;
  const cutoffs = Object.entries(byCode).sort(([a], [b]) => a.localeCompare(b));
  return createHash('sha256')
    .update(
      JSON.stringify([
        fallback,
        cutoffs,
        ELIGIBILITY_DEMOTE,
        PARENT_CREDIT,
        SIBLING_CREDIT,
        tree,
      ]),
    )
    .digest('hex')
    .slice(0, 8);
};

export const answerCacheKey = ({
  headers,
  query,
  body,
  cutoffWindow,
}: AnswerCacheRequest): string => {
  const request = JSON.stringify(
    {
      keyVersion: ANSWER_CACHE_KEY_VERSION,
      rulesVersion: RULES_VERSION,
      cutoffWindow,
      eligibility: eligibilityDemoteDigest(),
      locale: headers['accept-language'],
      query,
      body,
    },
    sortedKeys,
  );
  const hash = createHash('sha256').update(request).digest('hex');
  return `answer:v2:${headers['x-tenant-id']}:${hash}`;
};
