import { Module } from '@nestjs/common';
import { SharedElasticsearchModule } from 'src/common/providers/elasticsearch.module';
import { InternalRegionController } from './region.controller';
import { RegionReachService } from './region-reach.service';
import { RegionService } from './region.service';

/** RegionService alone, for modules that need it without mounting the routes. */
@Module({
  imports: [SharedElasticsearchModule],
  providers: [RegionService, RegionReachService],
  exports: [RegionService, RegionReachService],
})
export class RegionServiceModule {}

@Module({
  imports: [RegionServiceModule],
  controllers: [InternalRegionController],
})
export class RegionInternalModule {}
