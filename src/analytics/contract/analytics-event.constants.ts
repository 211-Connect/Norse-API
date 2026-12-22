/** Allowed values and limits of the analytics event contract. */

/** Event names. Closed: an unknown name breaks the contract. */
export const ANALYTICS_EVENT_NAMES = ['search', 'resource_fetch'] as const;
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
 * nav-from cookie). Closed: a new type starts in Norse and is added here in
 * the same change.
 */
export const REFINEMENT_TYPES = [
  'next_page',
  'refine',
  'widened_distance',
  'answered_questions',
] as const;
export type RefinementType = (typeof REFINEMENT_TYPES)[number];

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
/** Norse cuts utm_source to 100 characters before encoding it. */
export const UTM_SOURCE_MAX_LENGTH = 100;
/** Longest DNS name. */
export const HOST_MAX_LENGTH = 253;
/** Results asked for: 25-300 on v1, 1-300 on v2. */
export const SEARCH_LIMIT_MAX = 300;
