import { Module } from '@nestjs/common';
import { LINEAGE_EVENTS, LINEAGE_WAREHOUSE, SEARCH_IDS } from './lineage.ports';
import { LineageCallerGuard } from './lineage-caller.guard';
import { MongoLineageEvents, MongoSearchIds } from './mongo-lineage-sources';
import { ProvenanceController } from './provenance.controller';
import { ProvenanceService } from './provenance.service';
import { SnowflakeLineageWarehouse } from './snowflake-lineage-warehouse';

@Module({
  controllers: [ProvenanceController],
  providers: [
    ProvenanceService,
    LineageCallerGuard,
    { provide: LINEAGE_EVENTS, useClass: MongoLineageEvents },
    { provide: SEARCH_IDS, useClass: MongoSearchIds },
    { provide: LINEAGE_WAREHOUSE, useClass: SnowflakeLineageWarehouse },
  ],
})
export class LineageInternalModule {}
