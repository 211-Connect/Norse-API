import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  Equals,
  IsAlpha,
  IsIn,
  IsLowercase,
  IsOptional,
  IsString,
  IsUUID,
  Length,
} from 'class-validator';
import {
  CALLOUT_TYPE_MAX_LENGTH,
  TITLE_MAX_LENGTH,
  UiEvent,
} from '../analytics-event.constants';
import { BrowserEventWithPlaceDto } from './browser-event.dto';

/**
 * A browser event about the page, not a listing (table ui_events). Each event
 * name has its own class with only the fields it may carry.
 */
export abstract class UiEventDto extends BrowserEventWithPlaceDto {
  event: UiEvent;

  @ApiPropertyOptional({
    format: 'uuid',
    type: String,
    nullable: true,
    description: 'The search shown on the page, on a results page; else null.',
  })
  @IsOptional()
  @IsUUID('7')
  searchId?: string | null;
}

/** The visitor chose another language. */
export class LanguageSwitchEventDto extends UiEventDto {
  @ApiProperty({ enum: ['language_switch'] })
  @Equals('language_switch')
  event: 'language_switch';

  @ApiProperty({
    minLength: 2,
    maxLength: 3,
    example: 'es',
    description:
      'The language chosen, as a primary subtag like locale (Umami destinationLanguage).',
  })
  @IsString()
  @IsAlpha()
  @IsLowercase()
  @Length(2, 3)
  destinationLanguage: string;
}

/**
 * Safe exit (sent with sendBeacon: the page is being left) or the SMS share
 * control (shares the page by text message, not a listing's SMS contact).
 */
export class PlainUiEventDto extends UiEventDto {
  @ApiProperty({ enum: ['safe_exit_click', 'sms_click'] })
  @IsIn(['safe_exit_click', 'sms_click'])
  event: 'safe_exit_click' | 'sms_click';
}

/** A linked callout in the home layout. */
export class CalloutClickEventDto extends UiEventDto {
  @ApiProperty({ enum: ['callout_click'] })
  @Equals('callout_click')
  event: 'callout_click';

  @ApiProperty({
    minLength: 1,
    maxLength: CALLOUT_TYPE_MAX_LENGTH,
    description: 'The configured callout type, lower case.',
  })
  @IsString()
  @Length(1, CALLOUT_TYPE_MAX_LENGTH)
  calloutType: string;
}

/** A configured alert or highlight button. */
export class TitledUiEventDto extends UiEventDto {
  @ApiProperty({ enum: ['alert_click', 'highlight_click'] })
  @IsIn(['alert_click', 'highlight_click'])
  event: 'alert_click' | 'highlight_click';

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: TITLE_MAX_LENGTH,
    description:
      'The alert text or highlight title as shown; null when it has none. Norse cuts it to 200 characters.',
  })
  @IsOptional()
  @IsString()
  @Length(1, TITLE_MAX_LENGTH)
  title?: string | null;
}
