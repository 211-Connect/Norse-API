import { Module } from '@nestjs/common';
import { ResourceService } from './resource.service';
import { ResourceController } from './resource.controller';
import { ResourceIdsInternalController } from './resource-ids-internal.controller';
import { ResourceIdsService } from './resource-ids.service';
import { MongooseModule } from '@nestjs/mongoose';
import { Resource, ResourceSchema } from 'src/common/schemas/resource.schema';
import { Redirect, RedirectSchema } from 'src/common/schemas/redirect.schema';
import { AnalyticsEventsModule } from '../analytics/v2/events/analytics-events.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Resource.name, schema: ResourceSchema },
      { name: Redirect.name, schema: RedirectSchema },
    ]),
    AnalyticsEventsModule,
  ],
  controllers: [ResourceController, ResourceIdsInternalController],
  providers: [ResourceService, ResourceIdsService],
  exports: [ResourceService],
})
export class ResourceModule {}
