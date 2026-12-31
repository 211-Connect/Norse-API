/** Allowed values and limits of the analytics event contract. */

/**
 * Browser events about one listing, stored in resource_interaction_events.
 * Every one but resource_viewed is a click.
 */
export const RESOURCE_CLICK_EVENTS = [
  'phone_click',
  'website_click',
  'direction_click',
  'email_click',
  'website_button_click',
  'resource_details_click',
  'favorite_add_to_list',
] as const;
export type ResourceClickEvent = (typeof RESOURCE_CLICK_EVENTS)[number];
export const RESOURCE_INTERACTION_EVENTS = [
  'resource_viewed',
  ...RESOURCE_CLICK_EVENTS,
] as const;
export type ResourceInteractionEvent =
  (typeof RESOURCE_INTERACTION_EVENTS)[number];

/** Browser events about the page, not a listing, stored in ui_events. */
export const UI_EVENTS = [
  'language_switch',
  'safe_exit_click',
  'sms_click',
  'callout_click',
  'alert_click',
  'highlight_click',
] as const;
export type UiEvent = (typeof UI_EVENTS)[number];

/** Events Norse sends from the browser (through its interactions route). */
export const BROWSER_EVENT_NAMES = [
  ...RESOURCE_INTERACTION_EVENTS,
  ...UI_EVENTS,
  'search_step',
  'visit_link',
] as const;
export type BrowserEventName = (typeof BROWSER_EVENT_NAMES)[number];

/** Event names. Closed: an unknown name breaks the contract. */
export const ANALYTICS_EVENT_NAMES = [
  'search',
  'resource_fetch',
  ...BROWSER_EVENT_NAMES,
] as const;
export type AnalyticsEventName = (typeof ANALYTICS_EVENT_NAMES)[number];

/**
 * Versions of an event's shape. Raised only by a change old events would fail
 * (a renamed or removed field, a new required field); not the API version.
 */
export const ANALYTICS_EVENT_VERSIONS = [1] as const;
export type AnalyticsEventVersion = (typeof ANALYTICS_EVENT_VERSIONS)[number];

/**
 * Where the event came from: website (Norse pages), widget (a tenant's widget),
 * api (any other caller, e.g. a partner app). Closed: a new value is a contract change.
 */
export const ANALYTICS_SURFACES = ['website', 'widget', 'api'] as const;
export type AnalyticsSurface = (typeof ANALYTICS_SURFACES)[number];
/** Surfaces Norse may send; `api` is never sent, Norse-API sets it. */
export const NORSE_SURFACES = ['website', 'widget'] as const;

export const SEARCH_API_VERSIONS = ['v1', 'v2'] as const;
export type SearchApiVersion = (typeof SEARCH_API_VERSIONS)[number];

/** Kept equal to NeedState and UrgencyState in src/v2/rules/types.ts. */
export const NEED_STATES = ['use', 'ask'] as const;
export const NEED_SOURCES = ['caller', 'inferred'] as const;
export const URGENCY_SOURCES = ['caller', 'inferred', 'default'] as const;
export const URGENCY_STATES = ['use', 'ask', 'drop'] as const;

/**
 * Norse's Arcjet verdict (x-bot-verdict): allow, bot (an allowed crawler),
 * challenge, error (no decision, served anyway). Closed: a new verdict starts
 * in Norse and is added here in the same change.
 */
export const BOT_VERDICTS = ['allow', 'bot', 'challenge', 'error'] as const;
export type BotVerdict = (typeof BOT_VERDICTS)[number];

/**
 * Why a search follows parentRequestId (x-refinement-type, from Norse's
 * nav-from cookie). Closed, and the database checks the same list: a new type
 * needs a migration first, then this list, then Norse.
 *
 * `refine` is any other change of the search: several changes at once,
 * and every filter, sort, age or smaller distance stored before ISS-3462.
 */
export const REFINEMENT_TYPES = [
  'next_page',
  'refine',
  'widened_distance',
  'answered_questions',
  'filter_changed',
  'sort_changed',
  'age_changed',
  'narrowed_distance',
  'area_changed',
] as const;
export type RefinementType = (typeof REFINEMENT_TYPES)[number];

/** The orders `GET /search` takes in `sort` (SearchResourcesQueryDto). Closed. */
export const SEARCH_SORTS = [
  'relevance',
  'distance',
  'name',
  'organization',
] as const;
export type SearchSort = (typeof SEARCH_SORTS)[number];

/** found: returned; not_found: 404; error: the fetch failed. Closed. */
export const RESOURCE_FETCH_OUTCOMES = ['found', 'not_found', 'error'] as const;
export type ResourceFetchOutcome = (typeof RESOURCE_FETCH_OUTCOMES)[number];

/**
 * How the visitor reached a listing on a Norse page (x-entry): a search results
 * card, a topic card on the home page, or a deep link. Closed.
 */
export const RESOURCE_ENTRIES = [
  'search_card',
  'topic_card',
  'deep_link',
] as const;
export type ResourceEntry = (typeof RESOURCE_ENTRIES)[number];

/**
 * How the visitor reached a listing, as the page knows it (resource_viewed):
 * from a search results card or a topic card (nav-from), else a Norse share
 * link, another site (document.referrer) or none. Replaces deep_link, which
 * the page splits into the last three. Closed.
 */
export const BROWSER_ENTRIES = [
  'search_card',
  'topic_card',
  'shared',
  'external',
  'direct',
] as const;
export type BrowserEntry = (typeof BROWSER_ENTRIES)[number];

/** Where a listing was clicked: on a search results card or its own page. Closed. */
export const PLACEMENTS = ['search_card', 'resource_page'] as const;
export type Placement = (typeof PLACEMENTS)[number];

/**
 * Steps of v1 AI Classification (Norse's search dialog) that never reach the
 * search API: options shown, confirmed, skipped, the dialog closed without a
 * choice, the query edited while options were shown, and no prediction (the
 * dialog falls back to a text search). Closed.
 */
export const SEARCH_STEPS = [
  'options_shown',
  'confirmed',
  'skipped',
  'dismissed',
  'query_edited',
  'prediction_failed',
] as const;
export type SearchStep = (typeof SEARCH_STEPS)[number];

/** The scenarios of GET /search/predict that ask the person to choose (AiSearchScenario). */
export const CLARIFY_SCENARIOS = [
  'clarify_low_info',
  'clarify_multiple_labels',
] as const;
export type ClarifyScenario = (typeof CLARIFY_SCENARIOS)[number];

/** Why GET /search/predict gave no prediction: Norse's 8 s timeout or an error. Closed. */
export const PREDICTION_FAILURES = ['timeout', 'error'] as const;
export type PredictionFailure = (typeof PREDICTION_FAILURES)[number];

/**
 * A browser event's locale and destinationLanguage, as Norse's analyticsLocale() reduces a locale:
 * the language in lower case, a script kept (zh-Hant -> zh-hant), the region dropped (es-MX -> es).
 */
export const BROWSER_LOCALE_PATTERN = /^[a-z]{2,3}(-[a-z]{4})?$/;

/** Longest time to answer kept on a search_step: a day. */
export const SECONDS_TO_ANSWER_MAX = 86_400;
/** Largest PostgreSQL integer: a bigger value fails the whole writer job. */
export const INT_MAX = 2_147_483_647;

/** At most this many codes in one list of a search_step event. */
export const STEP_CODES_MAX = 50;
/** Longest title of an alert or highlight kept; Norse cuts longer ones. */
export const TITLE_MAX_LENGTH = 200;
/** Longest callout type. */
export const CALLOUT_TYPE_MAX_LENGTH = 64;

/** Ids that are not UUIDs: sessionId, consumerId, serviceAtLocationId, result ids. */
export const ID_MAX_LENGTH = 128;
export const NEED_CODE_MAX_LENGTH = 64;

/**
 * At most this many needs in one list of a search event. Keeps the writer's INSERT of a batch
 * (50 events) within PostgreSQL's 65 535 parameters.
 */
export const NEEDS_MAX = 50;
/** At most this many `key:value` entries in a search event's `filters`. */
export const FILTERS_MAX = 50;
/** Longest `key:value` entry in `filters`: the producer cuts longer ones. */
export const FILTER_MAX_LENGTH = 200;
/** Longest `queryLabel`: the producer cuts longer ones. */
export const QUERY_LABEL_MAX_LENGTH = 200;
/** Norse cuts utm_source to 100 characters before encoding it. */
export const UTM_SOURCE_MAX_LENGTH = 100;
/** Longest DNS name. */
export const HOST_MAX_LENGTH = 253;
/** Results asked for: 25-300 on v1, 1-300 on v2. */
export const SEARCH_LIMIT_MAX = 300;
