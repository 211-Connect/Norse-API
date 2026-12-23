import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  Equals,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  BROWSER_ENTRIES,
  BrowserEntry,
  ID_MAX_LENGTH,
  INT_MAX,
  PLACEMENTS,
  Placement,
  RESOURCE_CLICK_EVENTS,
  ResourceClickEvent,
  ResourceInteractionEvent,
} from '../analytics-event.constants';
import { BrowserEventWithPlaceDto } from './browser-event.dto';

/**
 * A browser event about one listing (table resource_interaction_events). Not
 * validated on its own: a ResourceViewedEventDto, ResourceClickEventDto or
 * FavoriteAddEventDto.
 */
export abstract class ResourceInteractionEventDto extends BrowserEventWithPlaceDto {
  event: ResourceInteractionEvent;

  @ApiProperty({
    minLength: 1,
    maxLength: ID_MAX_LENGTH,
    description: "The listing (Umami's resourceId).",
  })
  @IsString()
  @Length(1, ID_MAX_LENGTH)
  serviceAtLocationId: string;

  @ApiPropertyOptional({
    format: 'uuid',
    type: String,
    nullable: true,
    description:
      'The search whose results the listing was reached from; null without one. Required when rank is set.',
  })
  // Optional, unless there is a rank: a position means nothing without its search.
  @ValidateIf(
    (o: ResourceInteractionEventDto) =>
      (o.searchId !== null && o.searchId !== undefined) ||
      (o.rank !== null && o.rank !== undefined),
  )
  @IsUUID('7')
  searchId?: string | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 1,
    description:
      "Position of the listing in that search's results, from 1; null without a search.",
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(INT_MAX)
  rank?: number | null;
}

/** A listing's page was shown (Umami resource_viewed). */
export class ResourceViewedEventDto extends ResourceInteractionEventDto {
  @ApiProperty({ enum: ['resource_viewed'] })
  @Equals('resource_viewed')
  event: 'resource_viewed';

  @ApiProperty({
    enum: BROWSER_ENTRIES,
    description:
      'How the visitor got here: search_card or topic_card (from nav-from), else shared (a Norse share link), external (another site) or direct (no referrer).',
  })
  @IsIn(BROWSER_ENTRIES)
  entry: BrowserEntry;
}

/** A click on a listing's contact or action, on a results card or the listing's page. */
export class ResourceClickEventDto extends ResourceInteractionEventDto {
  @ApiProperty({
    enum: RESOURCE_CLICK_EVENTS.filter((e) => e !== 'favorite_add_to_list'),
  })
  @IsIn(RESOURCE_CLICK_EVENTS.filter((e) => e !== 'favorite_add_to_list'))
  event: Exclude<ResourceClickEvent, 'favorite_add_to_list'>;

  @ApiProperty({
    enum: PLACEMENTS,
    description:
      'Where it was clicked: a search results card or the listing page.',
  })
  @IsIn(PLACEMENTS)
  placement: Placement;
}

/** A listing added to a favourites list (only a successful add). */
export class FavoriteAddEventDto extends ResourceInteractionEventDto {
  @ApiProperty({ enum: ['favorite_add_to_list'] })
  @Equals('favorite_add_to_list')
  event: 'favorite_add_to_list';

  @ApiProperty({
    enum: PLACEMENTS,
    description:
      'Where it was clicked: a search results card or the listing page.',
  })
  @IsIn(PLACEMENTS)
  placement: Placement;

  @ApiProperty({
    minLength: 1,
    maxLength: ID_MAX_LENGTH,
    description: 'The favourites list it was added to.',
  })
  @IsString()
  @Length(1, ID_MAX_LENGTH)
  favoriteListId: string;
}
