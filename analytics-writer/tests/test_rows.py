import re
from pathlib import Path

from analytics_writer.contract import parse_event
from analytics_writer.rows import table_rows
from conftest import cache_hit, fixture

CACHE_ID = "01a2ee42-cddc-7dde-a1dd-0ba00ab4946b"


def test_search_row_maps_nested_fields():
    raw = fixture("search.website-v2")
    [(_, [row]), (_, needs), (_, fetches)] = table_rows([parse_event(raw)])
    assert row["event_id"] == row["search_id"] == row["request_id"]
    assert row["result_limit"] == raw["limit"]
    assert row["place_zip"] == raw["place"]["zip"]
    assert row["place_county_fips"] == raw["place"]["countyFips"]
    assert row["urgency_value"] == raw["urgency"]["value"]
    assert row["request_needs"] == raw["request"]["needs"]
    assert row["request_passed_needs"] == raw["request"]["passedNeeds"]
    assert row["results"] == raw["results"]
    assert row["results_from_search_id"] is None
    assert [n["code"] for n in needs] == [n["code"] for n in raw["needs"]]
    assert [n["position"] for n in needs] == list(range(1, len(raw["needs"]) + 1))
    assert fetches == []


def test_cache_row_has_no_call_fields():
    source = fixture("search.website-v1")
    [(_, [row]), *_] = table_rows([parse_event(cache_hit(source, CACHE_ID))])
    assert str(row["results_from_search_id"]) == source["searchId"]
    assert row["request_id"] is None and row["latency_ms"] is None
    assert row["cache_classify"] is None and row["cache_embedding"] is None and row["cache_answer"] is None
    assert row["query"] == source["query"]


def test_rows_in_fixed_table_order():
    events = [parse_event(fixture("resource_fetch.website")), parse_event(fixture("search.website-v2"))]
    assert [t for t, _ in table_rows(events)] == ["search_events", "search_event_needs", "resource_fetch_events"]


def test_every_search_row_has_the_same_columns():
    rows = [r for n in ("search.website-v1", "search.website-v2", "search.partner-api")
            for r in table_rows([parse_event(fixture(n))])[0][1]]
    assert len({tuple(r) for r in rows}) == 1


MIGRATION = next((Path(__file__).parents[2] / "analytics-db" / "migrations").glob("*_create_analytics_schema.sql")).read_text()
NOT_WRITTEN = {"inserted_at"}  # filled by the database


def table_columns(table: str) -> set[str]:
    body = re.search(rf"CREATE TABLE analytics\.{table} \((.*?)\n\) PARTITION BY", MIGRATION, re.S).group(1)
    names = {m.group(1) for m in re.finditer(r"^\s+([a-z_]+)\s+[a-z]", body, re.M)}
    return names - {"constraint", "primary", "check"} - NOT_WRITTEN


def test_rows_fill_every_column_of_the_migration():
    search = parse_event(fixture("search.website-v2"))
    fetch = parse_event(fixture("resource_fetch.website"))
    tables = dict(table_rows([search, fetch]))
    for table, rows in tables.items():
        assert set(rows[0]) == table_columns(table), table
