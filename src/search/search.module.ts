import { Module } from '@nestjs/common';
import { SearchService } from './search.service';
import { SearchController } from './search.controller';
import { CmsConfigModule } from 'src/cms-config/cms-config.module';
import { HybridSearchService } from './hybrid-search.service';
import { HybridSearchV1Service } from './hybrid-search-v1.service';
import { AiSearchService } from './ai-search.service';
import { RequestCacheModule } from 'src/common/services/cache/request-cache.module';
import { SharedElasticsearchModule } from 'src/common/providers/elasticsearch.module';
import { RegionServiceModule } from 'src/region/internal';
import { AnalyticsEventsModule } from 'src/analytics/v2/events/analytics-events.module';

@Module({
  controllers: [SearchController],
  providers: [
    SearchService,
    HybridSearchService,
    HybridSearchV1Service,
    AiSearchService,
  ],
  exports: [SearchService, HybridSearchService],
  imports: [
    CmsConfigModule,
    RequestCacheModule,
    SharedElasticsearchModule,
    RegionServiceModule,
    AnalyticsEventsModule,
  ],
})
export class SearchModule {}
