import { contractClassFor } from './contract-class';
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

describe('contractClassFor', () => {
  it('picks the class by event and, for search, by servedFrom', () => {
    expect(contractClassFor({ event: 'resource_fetch' })).toBe(
      ResourceFetchEventDto,
    );
    expect(contractClassFor({ event: 'search', servedFrom: 'norse_api' })).toBe(
      SearchFromApiEventDto,
    );
    expect(
      contractClassFor({ event: 'search', servedFrom: 'norse_cache' }),
    ).toBe(SearchFromCacheEventDto);
  });

  it.each([
    ['resource_viewed', ResourceViewedEventDto],
    ['phone_click', ResourceClickEventDto],
    ['website_click', ResourceClickEventDto],
    ['direction_click', ResourceClickEventDto],
    ['email_click', ResourceClickEventDto],
    ['website_button_click', ResourceClickEventDto],
    ['resource_details_click', ResourceClickEventDto],
    ['favorite_add_to_list', FavoriteAddEventDto],
    ['language_switch', LanguageSwitchEventDto],
    ['safe_exit_click', PlainUiEventDto],
    ['sms_click', PlainUiEventDto],
    ['callout_click', CalloutClickEventDto],
    ['alert_click', TitledUiEventDto],
    ['highlight_click', TitledUiEventDto],
    ['visit_link', VisitLinkEventDto],
  ])('picks the class of a browser event: %s', (event, cls) => {
    expect(contractClassFor({ event })).toBe(cls);
  });

  it.each([
    ['options_shown', OptionsShownStepEventDto],
    ['confirmed', ConfirmedStepEventDto],
    ['skipped', LeftOptionsStepEventDto],
    ['dismissed', LeftOptionsStepEventDto],
    ['query_edited', QueryEditedStepEventDto],
    ['prediction_failed', PredictionFailedStepEventDto],
  ])('picks a search_step class by step: %s', (step, cls) => {
    expect(contractClassFor({ event: 'search_step', step })).toBe(cls);
  });

  it('returns null for an unknown event, servedFrom or step', () => {
    expect(contractClassFor({ event: 'page_view' })).toBeNull();
    expect(contractClassFor({})).toBeNull();
    expect(contractClassFor({ event: 'search' })).toBeNull();
    expect(
      contractClassFor({ event: 'search', servedFrom: 'browser' }),
    ).toBeNull();
    expect(contractClassFor({ event: 'search_step' })).toBeNull();
    expect(
      contractClassFor({ event: 'search_step', step: 'toString' }),
    ).toBeNull();
    expect(
      contractClassFor({ event: 'search_step', step: 'question_shown' }),
    ).toBeNull();
  });
});
