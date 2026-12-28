import { INestApplication } from '@nestjs/common';
import { RELEASE_HEADER } from '../release/release-info';
import {
  REQUEST_ID_HEADER,
  SEARCH_ID_HEADER,
  requestIdMiddleware,
} from '../request-id/request-id';
import { useV2JsonBody } from '../../v2/search/v2-json-body';
import { apiVersioningOptions } from '../versioning/api-version';

/**
 * Request ID, CORS, versioning and the v2 body parser, shared by main.ts and the e2e specs so the
 * specs exercise the configuration production runs rather than a copy of it.
 * The request ID middleware goes first, so every response carries it, even
 * one refused by a later middleware.
 */
export function configureHttp(app: INestApplication) {
  app.use(requestIdMiddleware);
  app.enableCors({
    exposedHeaders: [RELEASE_HEADER, REQUEST_ID_HEADER, SEARCH_ID_HEADER],
  });
  app.enableVersioning(apiVersioningOptions);
  useV2JsonBody(app);
}
