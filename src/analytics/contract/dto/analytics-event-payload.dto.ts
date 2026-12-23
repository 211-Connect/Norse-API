import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsISO8601,
  IsIn,
  IsOptional,
  IsRFC3339,
  IsString,
  IsUUID,
  Length,
} from 'class-validator';
import {
  ANALYTICS_EVENT_NAMES,
  ANALYTICS_EVENT_VERSIONS,
  ANALYTICS_SURFACES,
  AnalyticsEventName,
  AnalyticsEventVersion,
  AnalyticsSurface,
  ID_MAX_LENGTH,
} from '../analytics-event.constants';

/**
 * Fields every analytics event payload carries except `sessionId`, which is
 * optional on events Norse-API makes (AnalyticsEventPayloadDto) and required on
 * browser events (BrowserEventDto). A subclass cannot make an inherited
 * @IsOptional() field required: class-validator applies every inherited
 * conditional validator. All fields are required except `consumerId`.
 */
export abstract class AnalyticsEventHeaderDto {
  @ApiProperty({
    enum: ANALYTICS_EVENT_NAMES,
    description:
      'Event name. Closed list: an unknown name breaks the contract.',
  })
  @IsIn(ANALYTICS_EVENT_NAMES)
  event: AnalyticsEventName;

  @ApiProperty({
    format: 'uuid',
    description:
      'UUIDv7, unique per event and the same on every queue retry, so the writer stores it once (primary key event_id, ts). A post sent again to ingest gets a new ts and would be stored twice, so Norse and the browser never retry one. Norse-API uses the requestId; a Norse cache hit uses its new searchId; the browser makes a new one.',
  })
  @IsUUID('7')
  eventId: string;

  @ApiProperty({
    enum: ANALYTICS_EVENT_VERSIONS,
    description: "Version of this event's contract.",
  })
  @IsIn(ANALYTICS_EVENT_VERSIONS)
  eventVersion: AnalyticsEventVersion;

  @ApiProperty({
    format: 'date-time',
    example: '2027-01-07T03:42:05.212Z',
    description:
      'When the event reached Norse-API, by the server clock, as an ISO 8601 date-time (producers send UTC, `toISOString()`). Not changed on retry.',
  })
  @IsRFC3339()
  @IsISO8601({ strict: true, strictSeparator: true })
  ts: string;

  @ApiProperty({ format: 'uuid', description: 'Tenant UUID.' })
  @IsUUID()
  tenantId: string;

  @ApiProperty({
    enum: ANALYTICS_SURFACES,
    description:
      'Where the event came from: website (Norse pages), widget, api (any other caller). Decides what is counted.',
  })
  @IsIn(ANALYTICS_SURFACES)
  surface: AnalyticsSurface;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: ID_MAX_LENGTH,
    description:
      'Gateway consumer from x-connect211-consumer, e.g. norse-web or a partner app; null when the gateway set none.',
  })
  @IsOptional()
  @IsString()
  @Length(1, ID_MAX_LENGTH)
  consumerId?: string | null;
}

/**
 * Fields every event Norse-API makes or a Norse cache hit carries. Each such
 * event class extends it, pins `event` and adds its own fields. `sessionId` and
 * `consumerId` may be null or left out.
 */
export class AnalyticsEventPayloadDto extends AnalyticsEventHeaderDto {
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: ID_MAX_LENGTH,
    description:
      'Norse session id (x-session-id, trusted only from norse-web); null without a session, e.g. partner apps.',
  })
  @IsOptional()
  @IsString()
  @Length(1, ID_MAX_LENGTH)
  sessionId?: string | null;
}
