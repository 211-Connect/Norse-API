import { Module } from '@nestjs/common';

import { AnalyticsQueueModule } from '../queue/analytics-queue.module';

import { AnalyticsIngestController } from './analytics-ingest.controller';
import { AnalyticsIngestService } from './analytics-ingest.service';
import { NorseWebGuard } from './norse-web.guard';

@Module({
  imports: [AnalyticsQueueModule],
  controllers: [AnalyticsIngestController],
  providers: [AnalyticsIngestService, NorseWebGuard],
})
export class AnalyticsIngestModule {}
