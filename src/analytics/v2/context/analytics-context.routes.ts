import { ResourceController } from '../../../resource/resource.controller';
import { SearchController } from '../../../search/search.controller';
import { V2SearchController } from '../../../v2/search/v2-search.controller';

/**
 * Controllers AnalyticsContextMiddleware runs on (AppModule.configure): the
 * search and resource_fetch events are written from their GET routes. One
 * list, so analytics-context.routes.spec.ts checks what the app wires.
 */
export const ANALYTICS_CONTEXT_CONTROLLERS = [
  SearchController,
  V2SearchController,
  ResourceController,
];
