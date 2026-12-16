"""Events to table rows. Column names follow analytics-db/migrations."""

from typing import Any

from .contract import Event, ResourceFetchEvent, SearchEvent, SearchFromApiEvent, SearchFromCacheEvent

Row = dict[str, Any]


def search_row(e: SearchEvent) -> Row:
    api = e if isinstance(e, SearchFromApiEvent) else None
    cache = e if isinstance(e, SearchFromCacheEvent) else None
    user = e.userPlace
    place = e.place
    return {
        "event_id": e.eventId,
        "ts": e.ts,
        "tenant_id": e.tenantId,
        "session_id": e.sessionId,
        "surface": e.surface,
        "consumer_id": e.consumerId,
        "event_version": e.eventVersion,
        "search_id": e.searchId,
        "request_id": api.requestId if api else None,
        "parent_request_id": e.parentRequestId,
        "refinement_type": e.refinementType,
        "results_from_search_id": cache.resultsFromSearchId if cache else None,
        "widget_id": e.widgetId,
        "website_id": e.websiteId,
        "utm_source": e.utmSource,
        "referrer_host": e.referrerHost,
        "bot_verdict": e.botVerdict,
        "user_zip": user.zip if user else None,
        "user_city": user.city if user else None,
        "user_county": user.county if user else None,
        "user_county_fips": user.countyFips if user else None,
        "user_state": user.state if user else None,
        "served_from": e.servedFrom,
        "page": e.page,
        "result_limit": e.limit,
        "api_version": e.apiVersion,
        "engine": e.engine,
        "model_version": e.modelVersion,
        "rules_version": e.rulesVersion,
        "query_type": e.queryType,
        "query": e.query,
        "locale": e.locale,
        "limited_locale": e.limitedLocale,
        "request_needs": e.request.needs if e.request else None,
        "request_passed_needs": e.request.passedNeeds if e.request else None,
        "request_urgency": e.request.urgency if e.request else None,
        "urgency_value": e.urgency.value if e.urgency else None,
        "urgency_source": e.urgency.source if e.urgency else None,
        "urgency_state": e.urgency.state if e.urgency else None,
        "questions": e.questions,
        "place_mode": place.mode if place else None,
        "place_distance": place.distance if place else None,
        "place_cell": place.cell if place else None,
        "place_zip": place.zip if place else None,
        "place_city": place.city if place else None,
        "place_county": place.county if place else None,
        "place_county_fips": place.countyFips if place else None,
        "place_state": place.state if place else None,
        "filters": e.filters,
        "result_count": e.resultCount,
        "weak_match": e.weakMatch,
        "results": e.results,
        "cache_classify": api.cacheHits.classify if api and api.cacheHits else None,
        "cache_embedding": api.cacheHits.embedding if api and api.cacheHits else None,
        "cache_answer": api.cacheHits.answer if api and api.cacheHits else None,
        "latency_ms": api.latencyMs if api else None,
    }


def need_rows(e: SearchEvent) -> list[Row]:
    return [
        {
            "event_id": e.eventId,
            "ts": e.ts,
            "position": position,
            "tenant_id": e.tenantId,
            "code": need.code,
            "state": need.state,
            "source": need.source,
            "confidence": need.confidence,
        }
        for position, need in enumerate(e.needs, start=1)
    ]


def fetch_row(e: ResourceFetchEvent) -> Row:
    return {
        "event_id": e.eventId,
        "ts": e.ts,
        "tenant_id": e.tenantId,
        "session_id": e.sessionId,
        "surface": e.surface,
        "consumer_id": e.consumerId,
        "event_version": e.eventVersion,
        "request_id": e.requestId,
        "search_id": e.searchId,
        "rank": e.rank,
        "service_at_location_id": e.serviceAtLocationId,
        "entry": e.entry,
        "outcome": e.outcome,
    }


def table_rows(events: list[Event]) -> list[tuple[str, list[Row]]]:
    """Rows per table, in the fixed insert order: searches, needs, resource fetches.

    The order matters: a need's aggregate trigger reads its search, and every writer and
    rebuild_daily take locks in this order, so they cannot deadlock.
    """
    searches = [e for e in events if isinstance(e, SearchEvent)]
    fetches = [e for e in events if isinstance(e, ResourceFetchEvent)]
    return [
        ("search_events", [search_row(e) for e in searches]),
        ("search_event_needs", [row for e in searches for row in need_rows(e)]),
        ("resource_fetch_events", [fetch_row(e) for e in fetches]),
    ]
