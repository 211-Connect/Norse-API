import { Event } from './contract';

/** Column name to value. Column names follow analytics-db/migrations. */
export type Row = Record<string, unknown>;

type Obj = Record<string, unknown> | null | undefined;

const field = (obj: unknown, key: string): unknown =>
  (obj as Obj)?.[key] ?? null;

export function searchRow(e: Event): Row {
  const api = e.servedFrom === 'norse_api';
  const user = e.userPlace;
  const place = e.place;
  const cacheHits = api ? e.cacheHits : null;
  return {
    event_id: e.eventId,
    ts: e.ts,
    tenant_id: e.tenantId,
    session_id: e.sessionId ?? null,
    surface: e.surface,
    consumer_id: e.consumerId ?? null,
    event_version: e.eventVersion,
    search_id: e.searchId,
    request_id: api ? e.requestId : null,
    parent_request_id: e.parentRequestId ?? null,
    refinement_type: e.refinementType ?? null,
    results_from_search_id: api ? null : e.resultsFromSearchId,
    widget_id: e.widgetId ?? null,
    website_id: e.websiteId ?? null,
    utm_source: e.utmSource ?? null,
    referrer_host: e.referrerHost ?? null,
    bot_verdict: e.botVerdict ?? null,
    user_zip: field(user, 'zip'),
    user_city: field(user, 'city'),
    user_county: field(user, 'county'),
    user_county_fips: field(user, 'countyFips'),
    user_state: field(user, 'state'),
    served_from: e.servedFrom,
    page: e.page,
    result_limit: e.limit,
    api_version: e.apiVersion ?? null,
    engine: e.engine ?? null,
    model_version: e.modelVersion ?? null,
    rules_version: e.rulesVersion ?? null,
    query_type: e.queryType ?? null,
    query: e.query ?? null,
    locale: e.locale ?? null,
    limited_locale: e.limitedLocale ?? null,
    request_needs: field(e.request, 'needs'),
    request_passed_needs: field(e.request, 'passedNeeds'),
    request_urgency: field(e.request, 'urgency'),
    urgency_value: field(e.urgency, 'value'),
    urgency_source: field(e.urgency, 'source'),
    urgency_state: field(e.urgency, 'state'),
    questions: e.questions ?? null,
    place_mode: field(place, 'mode'),
    place_distance: field(place, 'distance'),
    place_cell: field(place, 'cell'),
    place_zip: field(place, 'zip'),
    place_city: field(place, 'city'),
    place_county: field(place, 'county'),
    place_county_fips: field(place, 'countyFips'),
    place_state: field(place, 'state'),
    filters: e.filters ?? null,
    result_count: e.resultCount ?? null,
    weak_match: e.weakMatch ?? null,
    results: e.results ?? null,
    cache_classify: field(cacheHits, 'classify'),
    cache_embedding: field(cacheHits, 'embedding'),
    cache_answer: field(cacheHits, 'answer'),
    latency_ms: api ? (e.latencyMs ?? null) : null,
  };
}

export function needRows(e: Event): Row[] {
  const needs = (e.needs ?? []) as Record<string, unknown>[];
  return needs.map((need, i) => ({
    event_id: e.eventId,
    ts: e.ts,
    position: i + 1,
    tenant_id: e.tenantId,
    code: need.code,
    state: need.state,
    source: need.source,
    confidence: need.confidence ?? null,
  }));
}

export function fetchRow(e: Event): Row {
  return {
    event_id: e.eventId,
    ts: e.ts,
    tenant_id: e.tenantId,
    session_id: e.sessionId ?? null,
    surface: e.surface,
    consumer_id: e.consumerId ?? null,
    event_version: e.eventVersion,
    request_id: e.requestId,
    search_id: e.searchId ?? null,
    rank: e.rank ?? null,
    service_at_location_id: e.serviceAtLocationId,
    entry: e.entry ?? null,
    outcome: e.outcome,
  };
}

/**
 * Rows per table, in the fixed insert order: searches, needs, resource fetches. The order
 * matters: a need's aggregate trigger reads its search, and every writer and rebuild_daily
 * take locks in this order, so they cannot deadlock.
 */
export function tableRows(events: Event[]): [string, Row[]][] {
  const searches = events.filter((e) => e.event === 'search');
  const fetches = events.filter((e) => e.event === 'resource_fetch');
  return [
    ['search_events', searches.map(searchRow)],
    ['search_event_needs', searches.flatMap(needRows)],
    ['resource_fetch_events', fetches.map(fetchRow)],
  ];
}
