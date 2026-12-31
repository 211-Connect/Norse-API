import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsObject } from 'class-validator';

import { SearchCacheHitInputDto } from './search-cache-hit-input.dto';

export const INGEST_BATCH_MAX = 50;

/**
 * A batch of events from Norse. Each event stays a plain object here and is
 * checked against its own contract class by AnalyticsIngestService.
 */
export class IngestEventsDto {
  @ApiProperty({
    type: [SearchCacheHitInputDto],
    minItems: 1,
    maxItems: INGEST_BATCH_MAX,
    description:
      'Events to record, all for the x-tenant-id tenant: `search` with `servedFrom: "norse_cache"`, in the shape of SearchCacheHitInputDto, browser events in their stored shape with `userCoordinates` instead of `userPlace`, and visit_link in the shape of VisitLinkInputDto (its raw visitorId is replaced by an HMAC). `ts` and `consumerId` are set by Norse-API.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(INGEST_BATCH_MAX)
  @IsObject({ each: true })
  events: Record<string, unknown>[];
}
