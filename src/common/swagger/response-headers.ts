import type { HeadersObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { REQUEST_ID_HEADER, SEARCH_ID_HEADER } from '../request-id/request-id';

/** `x-request-id` and `x-search-id` on v1 and v2 search responses (ISS-2915). */
export const SEARCH_RESPONSE_HEADERS: HeadersObject = {
  [REQUEST_ID_HEADER]: {
    description: 'UUIDv7 Norse-API issues for this request.',
    schema: { type: 'string', format: 'uuid' },
  },
  [SEARCH_ID_HEADER]: {
    description: 'ID of this search, equal to x-request-id.',
    schema: { type: 'string', format: 'uuid' },
  },
};
