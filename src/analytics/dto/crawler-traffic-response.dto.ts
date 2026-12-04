import { ApiProperty } from '@nestjs/swagger';

import {
  BLOCKED_TRAFFIC_CLASSIFICATIONS,
  type BlockedTrafficClassification,
} from '../../common/schemas/blocked-traffic-hourly.schema';
import { CRAWLER_TRAFFIC_GRANULARITIES } from './crawler-traffic-query.dto';

/** Request counts per outcome. */
export class CrawlerTrafficCountsDto {
  @ApiProperty({ description: '403 from bot protection.', example: 120 })
  blocked: number;

  @ApiProperty({
    description: 'Denied on an observe-only host; the page was served.',
    example: 40,
  })
  logged: number;

  @ApiProperty({
    description: "403 from Arcjet's per-IP rate limit.",
    example: 5,
  })
  ipRateLimited: number;

  @ApiProperty({
    description:
      "429 from the per-minute limit, the tenant's or a named bot's (Redis, across instances).",
    example: 3,
  })
  rateLimited: number;

  @ApiProperty({
    description: '429 from the per-instance concurrency limit (in memory).',
    example: 2,
  })
  busy: number;

  @ApiProperty({ description: 'Allowed crawlers, served.', example: 900 })
  allowed: number;

  @ApiProperty({
    description:
      '429 from either load limit, recorded before busy and rate_limited were split.',
    example: 0,
  })
  shed: number;

  @ApiProperty({ description: 'Sum of all outcomes.', example: 1065 })
  total: number;
}

export class CrawlerTrafficByCrawlerDto extends CrawlerTrafficCountsDto {
  @ApiProperty({
    description:
      'Arcjet bot name; empty for requests with no identified crawler. For busy and rate_limited it is the bot the User-Agent names.',
    example: 'AHREFS_CRAWLER',
  })
  crawler: string;

  @ApiProperty({ enum: BLOCKED_TRAFFIC_CLASSIFICATIONS, example: 'seo' })
  classification: BlockedTrafficClassification;
}

export class CrawlerTrafficSeriesPointDto extends CrawlerTrafficCountsDto {
  @ApiProperty({
    description: 'Start of the UTC hour or day.',
    example: '2026-11-17T14:00:00.000Z',
  })
  bucket: string;
}

export class CrawlerTrafficResponse {
  @ApiProperty({ enum: CRAWLER_TRAFFIC_GRANULARITIES, example: 'day' })
  granularity: string;

  @ApiProperty({ type: CrawlerTrafficCountsDto })
  totals: CrawlerTrafficCountsDto;

  @ApiProperty({
    description:
      'Per crawler and classification, largest total first (top 100).',
    type: [CrawlerTrafficByCrawlerDto],
  })
  byCrawler: CrawlerTrafficByCrawlerDto[];

  @ApiProperty({
    description: 'Non-empty hour or day buckets in the range, oldest first.',
    type: [CrawlerTrafficSeriesPointDto],
  })
  series: CrawlerTrafficSeriesPointDto[];
}
