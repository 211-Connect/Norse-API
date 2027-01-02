import { HybridSearchV1Service } from '../hybrid-search-v1.service';
import { HybridSearchService } from '../hybrid-search.service';

/** The v1 search on the same stand-ins as a v2 service under test. */
export const v1Of = (hybrid: HybridSearchService): HybridSearchV1Service => {
  const { elasticsearchService, tenantConfigService, requestCacheService } =
    hybrid as any;
  return new HybridSearchV1Service(
    elasticsearchService,
    tenantConfigService,
    requestCacheService,
    hybrid,
    (hybrid as any).metrics,
  );
};
