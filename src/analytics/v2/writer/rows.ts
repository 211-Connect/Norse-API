/** An event as queued by Norse-API; `event` names its table. */
export interface Event extends Record<string, unknown> {
  event: 'search' | 'resource_fetch';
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
    filters: event.filters ?? null,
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

/**
 * Rows per table, in the fixed insert order: searches, needs, resource fetches. The order
 * matters: a need's aggregate trigger reads its search, and every writer and rebuild_daily
 * take locks in this order, so they cannot deadlock.
 */
export function tableRows(events: Event[]): TableRows[] {
  const searches = events.filter((event) => event.event === 'search');
  const fetches = events.filter((event) => event.event === 'resource_fetch');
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
  ];
}
