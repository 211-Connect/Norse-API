import {
  AnalyticsEventName,
  RESOURCE_INTERACTION_EVENTS,
  UI_EVENTS,
} from '../../contract/analytics-event.constants';

/** An event as queued by Norse-API; `event` names its table. */
export interface Event extends Record<string, unknown> {
  event: AnalyticsEventName;
}

/** Column name to value. Column names follow analytics-db/migrations. */
export type Row = Record<string, unknown>;

/** One table's rows. Only rows of event tables count as stored events. */
export interface TableRows {
  table: string;
  rows: Row[];
  countsEvents: boolean;
}

/** `parent[key]`; null when the parent or the key is missing. */
const nested = (parent: unknown, key: string): unknown =>
  (parent as Record<string, unknown> | null | undefined)?.[key] ?? null;

export function searchRow(event: Event): Row {
  // A cache hit made no API call: no request id, latency or cache flags.
  const fromApi = event.servedFrom === 'norse_api';
  const cacheHits = fromApi ? event.cacheHits : null;
  const { userPlace, place, request, urgency } = event;
  return {
    event_id: event.eventId,
    ts: event.ts,
    tenant_id: event.tenantId,
    session_id: event.sessionId ?? null,
    surface: event.surface,
    consumer_id: event.consumerId ?? null,
    event_version: event.eventVersion,
    search_id: event.searchId,
    request_id: fromApi ? event.requestId : null,
    parent_request_id: event.parentRequestId ?? null,
    refinement_type: event.refinementType ?? null,
    results_from_search_id: fromApi ? null : event.resultsFromSearchId,
    widget_id: event.widgetId ?? null,
    website_id: event.websiteId ?? null,
    utm_source: event.utmSource ?? null,
    referrer_host: event.referrerHost ?? null,
    bot_verdict: event.botVerdict ?? null,
    user_zip: nested(userPlace, 'zip'),
    user_city: nested(userPlace, 'city'),
    user_county: nested(userPlace, 'county'),
    user_county_fips: nested(userPlace, 'countyFips'),
    user_state: nested(userPlace, 'state'),
    served_from: event.servedFrom,
    page: event.page,
    result_limit: event.limit,
    api_version: event.apiVersion ?? null,
    engine: event.engine ?? null,
    model_version: event.modelVersion ?? null,
    rules_version: event.rulesVersion ?? null,
    query_type: event.queryType ?? null,
    query: event.query ?? null,
    locale: event.locale ?? null,
    limited_locale: event.limitedLocale ?? null,
    request_needs: nested(request, 'needs'),
    request_passed_needs: nested(request, 'passedNeeds'),
    request_urgency: nested(request, 'urgency'),
    urgency_value: nested(urgency, 'value'),
    urgency_source: nested(urgency, 'source'),
    urgency_state: nested(urgency, 'state'),
    questions: event.questions ?? null,
    place_mode: nested(place, 'mode'),
    place_distance: nested(place, 'distance'),
    place_cell: nested(place, 'cell'),
    place_zip: nested(place, 'zip'),
    place_city: nested(place, 'city'),
    place_county: nested(place, 'county'),
    place_county_fips: nested(place, 'countyFips'),
    place_state: nested(place, 'state'),
    query_label: event.queryLabel ?? null,
    filters: event.filters ?? null,
    sort: event.sort ?? null,
    result_count: event.resultCount ?? null,
    weak_match: event.weakMatch ?? null,
    results: event.results ?? null,
    cache_classify: nested(cacheHits, 'classify'),
    cache_embedding: nested(cacheHits, 'embedding'),
    cache_answer: nested(cacheHits, 'answer'),
    latency_ms: fromApi ? (event.latencyMs ?? null) : null,
  };
}

export function needRows(event: Event): Row[] {
  // The database checks each need's shape.
  const needs = (event.needs ?? []) as Record<string, unknown>[];
  return needs.map((need, i) => ({
    event_id: event.eventId,
    ts: event.ts,
    position: i + 1,
    tenant_id: event.tenantId,
    code: need.code,
    state: need.state,
    source: need.source,
    confidence: need.confidence ?? null,
  }));
}

export function fetchRow(event: Event): Row {
  return {
    event_id: event.eventId,
    ts: event.ts,
    tenant_id: event.tenantId,
    session_id: event.sessionId ?? null,
    surface: event.surface,
    consumer_id: event.consumerId ?? null,
    event_version: event.eventVersion,
    request_id: event.requestId,
    search_id: event.searchId ?? null,
    rank: event.rank ?? null,
    service_at_location_id: event.serviceAtLocationId,
    entry: event.entry ?? null,
    outcome: event.outcome,
  };
}

/** The columns every browser event table starts with. */
function browserHeader(event: Event): Row {
  return {
    event_id: event.eventId,
    ts: event.ts,
    tenant_id: event.tenantId,
    session_id: event.sessionId,
    surface: event.surface,
    consumer_id: event.consumerId ?? null,
    event_version: event.eventVersion,
    website_id: event.websiteId ?? null,
    client_ts: event.clientTs,
    locale: event.locale,
  };
}

function userPlaceColumns(event: Event): Row {
  const { userPlace } = event;
  return {
    user_zip: nested(userPlace, 'zip'),
    user_city: nested(userPlace, 'city'),
    user_county: nested(userPlace, 'county'),
    user_county_fips: nested(userPlace, 'countyFips'),
    user_state: nested(userPlace, 'state'),
  };
}

export function resourceInteractionRow(event: Event): Row {
  return {
    ...browserHeader(event),
    ...userPlaceColumns(event),
    event: event.event,
    search_id: event.searchId ?? null,
    rank: event.rank ?? null,
    service_at_location_id: event.serviceAtLocationId,
    entry: event.entry ?? null,
    placement: event.placement ?? null,
    favorite_list_id: event.favoriteListId ?? null,
  };
}

export function uiRow(event: Event): Row {
  return {
    ...browserHeader(event),
    ...userPlaceColumns(event),
    event: event.event,
    search_id: event.searchId ?? null,
    destination_language: event.destinationLanguage ?? null,
    callout_type: event.calloutType ?? null,
    title: event.title ?? null,
  };
}

export function searchStepRow(event: Event): Row {
  return {
    ...browserHeader(event),
    ...userPlaceColumns(event),
    step: event.step,
    flow_id: event.flowId,
    search_id: event.searchId ?? null,
    scenario: event.scenario ?? null,
    option_codes: event.optionCodes ?? null,
    preselected_codes: event.preselectedCodes ?? null,
    visible_options: event.visibleOptions ?? null,
    selected_codes: event.selectedCodes ?? null,
    toggles: event.toggles ?? null,
    seconds_to_answer: event.secondsToAnswer ?? null,
    failure_reason: event.failureReason ?? null,
  };
}

export function visitLinkRow(event: Event): Row {
  return {
    ...browserHeader(event),
    visitor_hash: event.visitorHash,
    key_version: event.keyVersion,
    is_new_visitor: event.isNewVisitor,
  };
}

const RESOURCE_INTERACTIONS: readonly string[] = RESOURCE_INTERACTION_EVENTS;
const UI: readonly string[] = UI_EVENTS;

/**
 * Rows per table, in the fixed insert order: searches, needs, resource fetches, then the
 * browser event tables. The order matters: a need's aggregate trigger reads its search, and
 * every writer and rebuild_daily take locks in this order, so they cannot deadlock.
 */
export function tableRows(events: Event[]): TableRows[] {
  const of = (match: (name: string) => boolean) =>
    events.filter((event) => match(event.event));
  const searches = of((name) => name === 'search');
  const fetches = of((name) => name === 'resource_fetch');
  return [
    {
      table: 'search_events',
      rows: searches.map(searchRow),
      countsEvents: true,
    },
    {
      table: 'search_event_needs',
      rows: searches.flatMap(needRows),
      countsEvents: false,
    },
    {
      table: 'resource_fetch_events',
      rows: fetches.map(fetchRow),
      countsEvents: true,
    },
    {
      table: 'resource_interaction_events',
      rows: of((name) => RESOURCE_INTERACTIONS.includes(name)).map(
        resourceInteractionRow,
      ),
      countsEvents: true,
    },
    {
      table: 'ui_events',
      rows: of((name) => UI.includes(name)).map(uiRow),
      countsEvents: true,
    },
    {
      table: 'search_step_events',
      rows: of((name) => name === 'search_step').map(searchStepRow),
      countsEvents: true,
    },
    {
      table: 'visit_links',
      rows: of((name) => name === 'visit_link').map(visitLinkRow),
      countsEvents: true,
    },
  ];
}
