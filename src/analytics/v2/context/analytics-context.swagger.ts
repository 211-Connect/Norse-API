import { applyDecorators } from '@nestjs/common';
import { ApiHeader } from '@nestjs/swagger';

import { REFINEMENT_TYPES } from '../../contract/analytics-event.constants';
import { NAVIGATION_HEADERS, RANK_MAX } from './analytics-context';

/**
 * Optional headers on GET /search: this search follows an earlier one. Only
 * the navigation headers are documented; Norse's own context headers are
 * read only from norse-web and are not part of the public API.
 */
export function ApiSearchNavigationHeaders() {
  return applyDecorators(
    ApiHeader({
      name: NAVIGATION_HEADERS.parentRequestId,
      required: false,
      description:
        'Analytics: the x-search-id of the search this one follows (next page or a refinement). Ignored unless a UUIDv7.',
      schema: { type: 'string', format: 'uuid' },
    }),
    ApiHeader({
      name: NAVIGATION_HEADERS.refinementType,
      required: false,
      description:
        'Analytics: how this search follows x-parent-request-id. Other values are ignored.',
      schema: { type: 'string', enum: [...REFINEMENT_TYPES] },
    }),
  );
}

/** Optional headers on GET /resource/:id: the listing was opened from search results. */
export function ApiResourceNavigationHeaders() {
  return applyDecorators(
    ApiHeader({
      name: NAVIGATION_HEADERS.searchId,
      required: false,
      description:
        'Analytics: the x-search-id of the search whose results this listing was opened from. Ignored unless a UUIDv7.',
      schema: { type: 'string', format: 'uuid' },
    }),
    ApiHeader({
      name: NAVIGATION_HEADERS.rank,
      required: false,
      description:
        "Analytics: the listing's position in that search's results, from 1.",
      schema: { type: 'integer', minimum: 1, maximum: RANK_MAX },
    }),
  );
}
