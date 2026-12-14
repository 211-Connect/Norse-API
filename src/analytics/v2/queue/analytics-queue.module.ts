import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { AnalyticsRedisService } from '../analytics-redis.service';
import { AnalyticsEventQueue } from './analytics-event-queue.service';

@Module({
  imports: [ConfigModule],
  providers: [AnalyticsRedisService, AnalyticsEventQueue],
  exports: [AnalyticsEventQueue],
})
export class AnalyticsQueueModule {}
