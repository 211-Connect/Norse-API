import { createHash } from 'crypto';
import { HeadersDto } from '../../common/dto/headers.dto';
import { SearchResourcesBodyDto } from '../../search/dto/search-body.dto';
import tree from '../../search/internal/eligibility-tree.json';
import { RULES_VERSION } from '../rules';
import { ELIGIBILITY_DEMOTE } from '../rules/config';
import {
  CHILD_MAX_BELOW,
  OLDER_MIN,
  PARENT_CREDIT,
  SIBLING_CREDIT,
} from '../rules/eligibility-settings';
import { CrisisPoolSettings } from './crisis-pool';
import { V2SearchQueryDto } from './dto/v2-search-query.dto';
import { eligibilityCutoffParts } from './eligibility-cutoff-parts';

export const ANSWER_CACHE_KEY_VERSION = 8;

export interface AnswerCacheRequest {
  headers: HeadersDto;
  query: V2SearchQueryDto;
  body?: SearchResourcesBodyDto;
  cutoffWindow: boolean;
  byEvidence?: boolean;
  crisisPool: CrisisPoolSettings;
  town?: string;
}

const sortedKeys = (_key: string, value: unknown): unknown =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)),
      )
    : value;

export const eligibilityDemoteDigest = (): string => {
  return createHash('sha256')
    .update(
      JSON.stringify([
        ...eligibilityCutoffParts(),
        ELIGIBILITY_DEMOTE,
        PARENT_CREDIT,
        SIBLING_CREDIT,
        CHILD_MAX_BELOW,
        OLDER_MIN,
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
  byEvidence,
  crisisPool,
  town,
}: AnswerCacheRequest): string => {
  const request = JSON.stringify(
    {
      keyVersion: ANSWER_CACHE_KEY_VERSION,
      rulesVersion: RULES_VERSION,
      cutoffWindow,
      ...(byEvidence && { byEvidence }),
      eligibility: eligibilityDemoteDigest(),
      crisisPoolCutoff: crisisPool.cutoff,
      crisisPoolGrade: crisisPool.grade,
      locale: headers['accept-language'],
      query,
      body,
      ...(town !== undefined && { town }),
    },
    sortedKeys,
  );
  const hash = createHash('sha256').update(request).digest('hex');
  return `answer:v2:${headers['x-tenant-id']}:${hash}`;
};
