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

export const ANSWER_CACHE_KEY_VERSION = 11;

export interface AnswerCacheRequest {
  headers: HeadersDto;
  query: V2SearchQueryDto;
  body?: SearchResourcesBodyDto;
  cutoffWindow: boolean;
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

const requestKey = (
  entry: string,
  {
    headers,
    query,
    body,
    cutoffWindow,
    crisisPool,
    town,
  }: Omit<AnswerCacheRequest, 'query'> & { query: object },
  parts: object = {},
): string => {
  const request = JSON.stringify(
    {
      keyVersion: ANSWER_CACHE_KEY_VERSION,
      rulesVersion: RULES_VERSION,
      cutoffWindow,
      eligibility: eligibilityDemoteDigest(),
      crisisPoolCutoff: crisisPool.cutoff,
      crisisPoolGrade: crisisPool.grade,
      locale: headers['accept-language'],
      query,
      body,
      ...(town !== undefined && { town }),
      ...parts,
    },
    sortedKeys,
  );
  const hash = createHash('sha256').update(request).digest('hex');
  return `${entry}:v2:${headers['x-tenant-id']}:${hash}`;
};

export const answerCacheKey = (request: AnswerCacheRequest): string =>
  requestKey('answer', request);

/** The request fields that choose what an answer shows of a list, never which services the list holds or their order. */
export const PAGE_ONLY_FIELDS = [
  'page',
  'limit',
  'include_pins',
  'tabs',
  'need_tab',
] as const satisfies readonly (keyof V2SearchQueryDto)[];

const isPageOnly = (field: string): boolean =>
  (PAGE_ONLY_FIELDS as readonly string[]).includes(field);

/** One key for all pages of a list; `tab` is the need tab whose order it holds. */
export const listOrderCacheKey = (
  request: AnswerCacheRequest,
  tab: string,
): string => {
  const query = Object.fromEntries(
    Object.entries(request.query).filter(([field]) => !isPageOnly(field)),
  );
  return requestKey('list-order', { ...request, query }, { tab });
};
