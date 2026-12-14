import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LINEAGE_EVENTS, LINEAGE_WAREHOUSE, SEARCH_IDS } from './lineage.ports';
import { LineageCache } from './lineage-cache';
import { LaneLimits, LineageLanes } from './lineage-lanes';
import { MongoLineageEvents, MongoSearchIds } from './mongo-lineage-sources';
import { ProvenanceController } from './provenance.controller';
import { ProvenanceService } from './provenance.service';
import { SnowflakeLineageWarehouse } from './snowflake-lineage-warehouse';

@Module({
  controllers: [ProvenanceController],
  providers: [
    ProvenanceService,
    LineageCache,
    {
      provide: LineageLanes,
      useFactory: (config: ConfigService) =>
        new LineageLanes(config.get<LaneLimits>('lineage.lanes')!),
      inject: [ConfigService],
    },
    { provide: LINEAGE_EVENTS, useClass: MongoLineageEvents },
    { provide: SEARCH_IDS, useClass: MongoSearchIds },
    { provide: LINEAGE_WAREHOUSE, useClass: SnowflakeLineageWarehouse },
  ],
})
export class LineageInternalModule {}
