import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  Equals,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Min,
} from 'class-validator';
import {
  ID_MAX_LENGTH,
  RESOURCE_ENTRIES,
  RESOURCE_FETCH_OUTCOMES,
  ResourceEntry,
  ResourceFetchOutcome,
} from '../analytics-event.constants';
import { AnalyticsEventPayloadDto } from './analytics-event-payload.dto';

/** A listing opened through the API (GET /resource/:id), for every caller. */
export class ResourceFetchEventDto extends AnalyticsEventPayloadDto {
  @ApiProperty({ enum: ['resource_fetch'] })
  @Equals('resource_fetch')
  event: 'resource_fetch';

  @ApiProperty({
    format: 'uuid',
    description: 'Norse-API request id; also the eventId.',
  })
  @IsUUID('7')
  requestId: string;

  @ApiPropertyOptional({
    format: 'uuid',
    type: String,
    nullable: true,
    description:
      'The search whose results the listing was opened from (x-search-id); null without one, e.g. a deep link.',
  })
  @IsOptional()
  @IsUUID('7')
  searchId?: string | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 1,
    description:
      "Position of the listing in that search's results, from 1 (x-rank); null without a search.",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  rank?: number | null;

  @ApiProperty({
    minLength: 1,
    maxLength: ID_MAX_LENGTH,
    description: 'The listing that was asked for.',
  })
  @IsString()
  @Length(1, ID_MAX_LENGTH)
  serviceAtLocationId: string;

  @ApiPropertyOptional({
    enum: RESOURCE_ENTRIES,
    nullable: true,
    description:
      'How the visitor reached the listing on a Norse page (x-entry): search_card, topic_card or deep_link; null for calls with no Norse page behind them (surface api).',
  })
  @IsOptional()
  @IsIn(RESOURCE_ENTRIES)
  entry?: ResourceEntry | null;

  @ApiProperty({
    enum: RESOURCE_FETCH_OUTCOMES,
    description: 'found: returned; not_found: 404; error: the fetch failed.',
  })
  @IsIn(RESOURCE_FETCH_OUTCOMES)
  outcome: ResourceFetchOutcome;
}
