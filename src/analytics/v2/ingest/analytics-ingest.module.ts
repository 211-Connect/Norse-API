import { Module } from '@nestjs/common';

import { AnalyticsIngestController } from './analytics-ingest.controller';
import { AnalyticsIngestService } from './analytics-ingest.service';
import { NorseWebGuard } from './norse-web.guard';

@Module({
  controllers: [AnalyticsIngestController],
  providers: [AnalyticsIngestService, NorseWebGuard],
})
export class AnalyticsIngestModule {}
