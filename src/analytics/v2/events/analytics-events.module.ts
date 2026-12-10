import { Module } from '@nestjs/common';

import { GeocodingModule } from '../../../geocoding/geocoding.module';
import { SearchEventService } from './search-event.service';
import { SearchPlaceService } from './search-place.service';

@Module({
  imports: [GeocodingModule],
  providers: [SearchEventService, SearchPlaceService],
  exports: [SearchEventService],
})
export class AnalyticsEventsModule {}
