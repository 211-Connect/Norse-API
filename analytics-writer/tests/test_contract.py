import json

import pytest

from analytics_writer.contract import (
    InvalidEvent,
    ResourceFetchEvent,
    SearchFromApiEvent,
    SearchFromCacheEvent,
    parse_event,
)
from conftest import FIXTURES, cache_hit, fixture

API_FIXTURES = [n for n in FIXTURES if n.startswith("search.") and n != "search.norse-cache"]
CACHE_ID = "01a2ee42-cddc-7dde-a1dd-0ba00ab4946b"


@pytest.mark.parametrize("name", API_FIXTURES)
def test_api_search_fixtures_pass(name):
    assert isinstance(parse_event(fixture(name)), SearchFromApiEvent)


def test_resource_fetch_fixture_passes():
    assert isinstance(parse_event(fixture("resource_fetch.website")), ResourceFetchEvent)


def test_full_cache_hit_passes():
    event = parse_event(cache_hit(fixture("search.website-v1"), CACHE_ID))
    assert isinstance(event, SearchFromCacheEvent)


def test_cache_hit_without_results_fails_until_iss_3068():
    # Today's Norse sends a cache hit with no query, locale or results; the database refuses it.
    with pytest.raises(InvalidEvent, match="results: Field required"):
        parse_event(fixture("search.norse-cache"))


def reason(payload) -> str:
    with pytest.raises(InvalidEvent) as error:
        parse_event(payload)
    return error.value.reason


def test_unknown_event_and_served_from():
    assert "unknown event" in reason({**fixture("resource_fetch.website"), "event": "click"})
    assert "unknown servedFrom" in reason({**fixture("search.website-v1"), "servedFrom": "x"})
    assert "not an object" in reason(["search"])


def test_unknown_field_fails():
    assert "extra" in reason({**fixture("search.website-v1"), "keyId": "k1"}).lower()
    event = fixture("search.website-v2")
    event["place"]["lat"] = 1
    assert "place.lat" in reason(event)


def test_query_length_limit():
    event = fixture("search.website-v1")
    event["query"] = "a" * 500
    parse_event(event)
    event["query"] = "a" * 501
    assert "query" in reason(event)


def test_nul_character_fails():
    event = fixture("search.website-v1")
    event["query"] = "food\x00bank"
    assert "NUL" in reason(event)
    event = fixture("search.website-v1")
    event["results"] = ["ok", "bad\x00"]
    assert "NUL" in reason(event)


def test_lone_surrogate_fails():
    # Node writes a lone UTF-16 surrogate as "\ud800" in JSON; PostgreSQL cannot store it.
    event = json.loads('{"query": "fo\\ud800od"}') | {k: v for k, v in fixture("search.website-v1").items() if k != "query"}
    assert event["query"] == "fo\ud800od"
    assert "valid Unicode" in reason(event)


def test_needs_at_most_50():
    event = fixture("search.website-v2")
    event["needs"] = [event["needs"][0]] * 51
    assert "needs" in reason(event)
    event["needs"] = [event["needs"][0]] * 50
    parse_event(event)
    event = fixture("search.website-v2")
    event["request"]["passedNeeds"] = ["N-FOD"] * 51
    assert "passedNeeds" in reason(event)


def test_unknown_value_is_kept_short():
    long = "x" * 5000
    assert len(reason({**fixture("resource_fetch.website"), "event": long})) < 80
    assert reason({**fixture("resource_fetch.website"), "event": {"a": long}}) == "unknown event: dict"


def test_integers_within_int4():
    event = fixture("search.website-v1")
    event["resultCount"] = 2**31
    assert "resultCount" in reason(event)
    event = fixture("resource_fetch.website")
    event["rank"] = 2**31
    assert "rank" in reason(event)


def test_no_implicit_conversion():
    event = fixture("search.website-v1")
    event["page"] = "1"
    assert "page" in reason(event)
    event = fixture("search.website-v1")
    event["weakMatch"] = "true"
    assert "weakMatch" in reason(event)


def test_search_id_must_equal_event_id():
    event = fixture("search.website-v1")
    event["searchId"] = CACHE_ID
    assert "searchId must equal eventId" in reason(event)


def test_rank_needs_search_id():
    event = fixture("resource_fetch.website")
    event["searchId"] = None
    event["rank"] = 2
    assert "rank needs a searchId" in reason(event)
    event["rank"] = None
    parse_event(event)


def test_ids_are_uuid_v7():
    event = fixture("resource_fetch.website")
    event["requestId"] = "6f1c2a9e-2d7b-4a51-9c3e-8b0f6d1e4a77"  # v4
    assert "UUIDv7" in reason(event)
    event["requestId"] = "01a2ee42-cddc-7dde-01dd-0ba00ab4946b"  # version 7, not the RFC variant
    parse_event(event)  # accepted, as class-validator's IsUUID('7')


def test_uuid_only_in_the_hyphenated_form():
    event = fixture("resource_fetch.website")
    event["tenantId"] = event["tenantId"].replace("-", "")
    assert "tenantId" in reason(event)
    event = fixture("resource_fetch.website")
    event["tenantId"] = "urn:uuid:" + event["tenantId"]
    assert "tenantId" in reason(event)


def test_ts_must_be_rfc3339():
    for bad in ("2027-01-07", "2027-01-07 04:02:11Z", "2027-01-07T04:02:11", 1700000000, "2027-02-30T00:00:00Z"):
        event = fixture("search.website-v1")
        event["ts"] = bad
        assert "ts" in reason(event), bad


def test_missing_optional_field_is_null():
    event = fixture("search.website-v1")
    event.pop("widgetId", None)
    event.pop("engine", None)
    parsed = parse_event(event)
    assert parsed.widgetId is None and parsed.engine is None


def test_resource_entry():
    event = fixture("resource_fetch.website")
    event["entry"] = "topic_card"
    assert parse_event(event).entry == "topic_card"
    event["entry"] = "banner"
    assert "entry" in reason(event)
