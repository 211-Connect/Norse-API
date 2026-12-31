import { Module } from '@nestjs/common';

import { AnalyticsEventsModule } from '../events/analytics-events.module';
import { AnalyticsQueueModule } from '../queue/analytics-queue.module';

import { AnalyticsIngestController } from './analytics-ingest.controller';
import { AnalyticsIngestService } from './analytics-ingest.service';
import { NorseWebGuard } from './norse-web.guard';
import { VisitorHashService } from './visitor-hash.service';

@Module({
  imports: [AnalyticsEventsModule, AnalyticsQueueModule],
  controllers: [AnalyticsIngestController],
  providers: [AnalyticsIngestService, NorseWebGuard, VisitorHashService],
})
export class AnalyticsIngestModule {}
