import copy
import json
from pathlib import Path

import pytest

FIXTURES = json.loads((Path(__file__).parent / "fixtures" / "contract-fixtures.json").read_text())


def fixture(name: str) -> dict:
    """A deep copy of a Norse-API contract fixture (src/analytics/contract/contract.spec.ts)."""
    return copy.deepcopy(FIXTURES[name])


def cache_hit(source: dict, event_id: str, results_from: str | None = None) -> dict:
    """A cache-hit search as Norse sends it after ISS-3068: the source search's fields, with its
    own ids and no request id, latency or cache hits."""
    event = copy.deepcopy(source)
    for key in ("requestId", "latencyMs", "cacheHits"):
        event.pop(key, None)
    event.update(
        eventId=event_id,
        searchId=event_id,
        servedFrom="norse_cache",
        resultsFromSearchId=results_from or source["searchId"],
        surface="website",
    )
    return event


@pytest.fixture
def fixtures():
    return fixture
