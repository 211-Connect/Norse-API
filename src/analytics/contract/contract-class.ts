import {
  RESOURCE_CLICK_EVENTS,
  ResourceClickEvent,
} from './analytics-event.constants';
import { ResourceFetchEventDto } from './dto/resource-fetch-event.dto';
import {
  FavoriteAddEventDto,
  ResourceClickEventDto,
  ResourceViewedEventDto,
} from './dto/resource-interaction-event.dto';
import {
  SearchFromApiEventDto,
  SearchFromCacheEventDto,
} from './dto/search-event.dto';
import {
  ConfirmedStepEventDto,
  LeftOptionsStepEventDto,
  OptionsShownStepEventDto,
  PredictionFailedStepEventDto,
  QueryEditedStepEventDto,
} from './dto/search-step-event.dto';
import {
  CalloutClickEventDto,
  LanguageSwitchEventDto,
  PlainUiEventDto,
  TitledUiEventDto,
} from './dto/ui-event.dto';
import { VisitLinkEventDto } from './dto/visit-link-event.dto';

export type AnalyticsEventClass =
  | typeof SearchFromApiEventDto
  | typeof SearchFromCacheEventDto
  | typeof ResourceFetchEventDto
  | BrowserEventClass;

/** The classes of the events the browser sends, as stored. */
export type BrowserEventClass =
  | typeof ResourceViewedEventDto
  | typeof ResourceClickEventDto
  | typeof FavoriteAddEventDto
  | typeof LanguageSwitchEventDto
  | typeof PlainUiEventDto
  | typeof CalloutClickEventDto
  | typeof TitledUiEventDto
  | typeof OptionsShownStepEventDto
  | typeof LeftOptionsStepEventDto
  | typeof ConfirmedStepEventDto
  | typeof QueryEditedStepEventDto
  | typeof PredictionFailedStepEventDto
  | typeof VisitLinkEventDto;

const SEARCH_STEP_CLASSES: Record<string, BrowserEventClass> = {
  options_shown: OptionsShownStepEventDto,
  confirmed: ConfirmedStepEventDto,
  skipped: LeftOptionsStepEventDto,
  dismissed: LeftOptionsStepEventDto,
  query_edited: QueryEditedStepEventDto,
  prediction_failed: PredictionFailedStepEventDto,
};

/**
 * The class of a browser event as stored: by `event`, and for `search_step` by
 * `step`. null for any other payload.
 */
export function browserEventClassFor(
  payload: Record<string, unknown>,
): BrowserEventClass | null {
  switch (payload.event) {
    case 'resource_viewed':
      return ResourceViewedEventDto;
    case 'favorite_add_to_list':
      return FavoriteAddEventDto;
    case 'language_switch':
      return LanguageSwitchEventDto;
    case 'safe_exit_click':
    case 'sms_click':
      return PlainUiEventDto;
    case 'callout_click':
      return CalloutClickEventDto;
    case 'alert_click':
    case 'highlight_click':
      return TitledUiEventDto;
    case 'search_step':
      return typeof payload.step === 'string' &&
        Object.prototype.hasOwnProperty.call(SEARCH_STEP_CLASSES, payload.step)
        ? SEARCH_STEP_CLASSES[payload.step]
        : null;
    case 'visit_link':
      return VisitLinkEventDto;
    default:
      return RESOURCE_CLICK_EVENTS.includes(payload.event as ResourceClickEvent)
        ? ResourceClickEventDto
        : null;
  }
}

/**
 * The contract class an unknown payload is checked against: by `event`, for
 * `search` by `servedFrom` and for `search_step` by `step`. null when no class
 * matches (an unknown event name, or a search with a missing or unknown
 * `servedFrom`, or a search_step with a missing or unknown `step`).
 */
export function contractClassFor(
  payload: Record<string, unknown>,
): AnalyticsEventClass | null {
  switch (payload.event) {
    case 'resource_fetch':
      return ResourceFetchEventDto;
    case 'search':
      if (payload.servedFrom === 'norse_api') return SearchFromApiEventDto;
      if (payload.servedFrom === 'norse_cache') return SearchFromCacheEventDto;
      return null;
    default:
      return browserEventClassFor(payload);
  }
}
