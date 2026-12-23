import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  Equals,
  IsISO8601,
  IsOptional,
  IsRFC3339,
  IsString,
  IsUUID,
  Length,
  Matches,
  ValidateNested,
} from 'class-validator';
import {
  BROWSER_LOCALE_PATTERN,
  BrowserEventName,
  ID_MAX_LENGTH,
} from '../analytics-event.constants';
import { AnalyticsEventHeaderDto } from './analytics-event-payload.dto';
import { UserPlaceDto } from './search-parts.dto';

/**
 * Fields every event from the browser carries. Norse's interactions route sets
 * `sessionId` (from the cookie), `tenantId`, `websiteId` and `surface` itself;
 * the page sets `eventId`, `clientTs` and `locale`. Not validated on its own.
 */
export abstract class BrowserEventDto extends AnalyticsEventHeaderDto {
  event: BrowserEventName;

  @ApiProperty({
    maxLength: ID_MAX_LENGTH,
    description:
      "Norse session id from the session-id cookie. Required: Norse's interactions route drops a request without the cookie.",
  })
  @IsString()
  @Length(1, ID_MAX_LENGTH)
  sessionId: string;

  @ApiProperty({
    enum: ['website'],
    description:
      'Always website: only Norse pages send browser events, never the widget or an API partner.',
  })
  @Equals('website')
  surface: 'website';

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description: "Tenant's Umami website id, set by Norse from the host.",
  })
  @IsOptional()
  @IsUUID()
  websiteId?: string | null;

  @ApiProperty({
    minLength: 2,
    maxLength: 3,
    example: 'es',
    description:
      'Language of the page, as Norse analyticsLocale() gives it: lower case, the region dropped, a script kept (es-MX -> es, zh-Hant -> zh-hant).',
  })
  @IsString()
  @Matches(BROWSER_LOCALE_PATTERN)
  locale: string;

  @ApiProperty({
    format: 'date-time',
    example: '2027-01-07T03:42:31.870Z',
    description:
      "When it happened, by the browser's clock, UTC from toISOString(). Only for the order of browser events within a session (one ingest batch shares one ts), never compared with a server event's ts; counting and partitions use ts.",
  })
  @IsRFC3339()
  @IsISO8601({ strict: true, strictSeparator: true })
  // A browser clock can say anything; the year 0000 or 1 would fail the table's timestamptz.
  @Matches(/^(19[7-9]\d|[2-9]\d{3})-/, {
    message: 'clientTs must be in the years 1970-9999',
  })
  clientTs: string;
}

/** A browser event that carries where the visitor is: every one but visit_link. */
export abstract class BrowserEventWithPlaceDto extends BrowserEventDto {
  @ApiPropertyOptional({
    type: UserPlaceDto,
    nullable: true,
    description:
      "Where the person is, at zip and county level only: Norse-API reverse-geocodes the visitor's rounded location that Norse sends as userCoordinates. null when unknown.",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => UserPlaceDto)
  userPlace?: UserPlaceDto | null;
}
