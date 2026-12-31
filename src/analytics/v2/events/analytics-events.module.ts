import { Module } from '@nestjs/common';

import { GeocodingModule } from '../../../geocoding/geocoding.module';
import { RegionServiceModule } from '../../../region/internal';
import { AnalyticsQueueModule } from '../queue/analytics-queue.module';
import { ResourceFetchEventService } from './resource-fetch-event.service';
import { SearchEventService } from './search-event.service';
import { SearchPlaceService } from './search-place.service';

@Module({
  imports: [GeocodingModule, RegionServiceModule, AnalyticsQueueModule],
  providers: [
    SearchEventService,
    SearchPlaceService,
    ResourceFetchEventService,
  ],
  exports: [SearchEventService, SearchPlaceService, ResourceFetchEventService],
})
export class AnalyticsEventsModule {}
