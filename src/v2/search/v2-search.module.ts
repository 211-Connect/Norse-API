import { Module } from '@nestjs/common';
import { CmsConfigModule } from 'src/cms-config/cms-config.module';
import { RequestCacheModule } from 'src/common/services/cache/request-cache.module';
import { MlBrokerModule } from 'src/ml-broker/ml-broker.module';
import { SharedElasticsearchModule } from 'src/common/providers/elasticsearch.module';
import { GeocodingModule } from 'src/geocoding/geocoding.module';
import { RegionServiceModule } from 'src/region/internal';
import { SearchModule } from '../../search/search.module';
import { TaxonomyModule } from '../../taxonomy/taxonomy.module';
import { AnalyticsEventsModule } from '../../analytics/v2/events/analytics-events.module';
import { UnderstandingService } from './understanding/understanding.service';
import { TypedTownService } from './typed-town/typed-town.service';
import { TenantSearchService } from './tenant-search.service';
import { SearchClassificationClient } from './search-classification.client';
import { V2AnswerCache } from './v2-answer-cache';
import { V2SearchEnabledGuard } from './v2-search-enabled.guard';
import { V2NeedsController } from './v2-needs.controller';
import { V2SearchController } from './v2-search.controller';
import { V2SearchService } from './v2-search.service';

@Module({
  imports: [
    SearchModule,
    AnalyticsEventsModule,
    MlBrokerModule,
    CmsConfigModule,
    RegionServiceModule,
    GeocodingModule,
    RequestCacheModule,
    SharedElasticsearchModule,
    TaxonomyModule,
  ],
  controllers: [V2SearchController, V2NeedsController],
  providers: [
    V2SearchService,
    TenantSearchService,
    SearchClassificationClient,
    V2AnswerCache,
    V2SearchEnabledGuard,
    TypedTownService,
    UnderstandingService,
  ],
  exports: [V2SearchService, TenantSearchService],
})
export class V2SearchModule {}
