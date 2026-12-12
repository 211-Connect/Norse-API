import { Module } from '@nestjs/common';

import { GeocodingModule } from '../../../geocoding/geocoding.module';
import { ResourceFetchEventService } from './resource-fetch-event.service';
import { SearchEventService } from './search-event.service';
import { SearchPlaceService } from './search-place.service';

@Module({
  imports: [GeocodingModule],
  providers: [
    SearchEventService,
    SearchPlaceService,
    ResourceFetchEventService,
  ],
  exports: [SearchEventService, ResourceFetchEventService],
})
export class AnalyticsEventsModule {}
