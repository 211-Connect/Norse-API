"""Against the local analytics-redis and analytics-db (compose.yaml, migrated with dbmate).

Run: ANALYTICS_WRITER_IT=true uv run --env-file .env pytest tests/test_integration.py
Each test uses a new tenant and new event ids, and deletes its rows at the end.
"""

import asyncio
import os
import secrets
import time
import uuid

import psycopg
import pytest
from bullmq import Queue, Worker
from psycopg_pool import AsyncConnectionPool

from analytics_writer.writer import Writer
from conftest import cache_hit, fixture

pytestmark = pytest.mark.skipif(
    os.environ.get("ANALYTICS_WRITER_IT") != "true", reason="set ANALYTICS_WRITER_IT=true"
)

TABLES = (
    "search_events", "search_event_needs", "resource_fetch_events", "search_daily",
    "search_daily_sessions", "search_daily_queries", "search_daily_places",
    "search_daily_needs", "search_daily_urgency", "resource_daily_fetches",
)


def uuid7() -> str:
    ms = int(time.time() * 1000)
    value = (ms << 80) | (0x7 << 76) | (secrets.randbits(12) << 64) | (0b10 << 62) | secrets.randbits(62)
    return str(uuid.UUID(int=value))


class Batch:
    """A v2 search with needs, a v1 search, a cache hit of the v1 search and a resource fetch
    from the v2 search, all for one new tenant."""

    def __init__(self):
        self.tenant = str(uuid.uuid4())
        v2, v1, fetch = fixture("search.website-v2"), fixture("search.website-v1"), fixture("resource_fetch.website")
        for e in (v2, v1, fetch):
            e["tenantId"] = self.tenant
            e["eventId"] = e["requestId"] = uuid7()
        for e in (v2, v1):
            e["searchId"] = e["eventId"]
            e["parentRequestId"] = None
            e["refinementType"] = None
        fetch["searchId"] = v2["searchId"]
        cache = cache_hit(v1, uuid7())
        self.events = [v2, v1, cache, fetch]
        self.needs = len(v2["needs"])


@pytest.fixture
async def admin():
    conn = await psycopg.AsyncConnection.connect(os.environ["ANALYTICS_WRITER_IT_ADMIN_URL"], autocommit=True)
    yield conn
    await conn.close()


@pytest.fixture
async def batch(admin):
    b = Batch()
    yield b
    for table in TABLES:
        await admin.execute(f"DELETE FROM analytics.{table} WHERE tenant_id = %s", (b.tenant,))


@pytest.fixture
async def pool():
    p = AsyncConnectionPool(os.environ["ANALYTICS_WRITER_DATABASE_URL"], min_size=1, max_size=1,
                            open=False, kwargs={"autocommit": True})
    await p.open()
    yield p
    await p.close()


class DeadLetters:
    def __init__(self):
        self.added = []

    async def add(self, name, data, opts):
        self.added.append((data, opts))


async def count(admin, sql: str, tenant: str) -> int:
    cur = await admin.execute(sql, (tenant,))
    return (await cur.fetchone())[0]


DAILY = TABLES[3:]


async def daily_snapshot(admin, tenant) -> dict:
    snapshot = {}
    for table in DAILY:
        cur = await admin.execute(f"SELECT * FROM analytics.{table} WHERE tenant_id = %s ORDER BY 1, 2, 3, 4", (tenant,))
        snapshot[table] = sorted(map(repr, await cur.fetchall()))
    return snapshot


async def daily_searches(admin, tenant) -> int:
    return await count(admin, "SELECT coalesce(sum(searches), 0) FROM analytics.search_daily WHERE tenant_id = %s", tenant)


async def test_batch_is_stored_once(admin, batch, pool):
    writer = Writer(pool, DeadLetters())
    first = await writer.handle({"events": batch.events})
    assert (first.stored.inserted, first.stored.duplicates, first.dead) == (4, 0, [])
    assert await count(admin, "SELECT count(*) FROM analytics.search_events WHERE tenant_id = %s", batch.tenant) == 3
    assert await count(admin, "SELECT count(*) FROM analytics.search_event_needs WHERE tenant_id = %s", batch.tenant) == batch.needs
    assert await count(admin, "SELECT count(*) FROM analytics.resource_fetch_events WHERE tenant_id = %s", batch.tenant) == 1
    assert await daily_searches(admin, batch.tenant) == 3
    before = await daily_snapshot(admin, batch.tenant)
    assert all(before[t] for t in DAILY if t != "search_daily_urgency" or batch.events[0].get("urgency")), before

    again = await writer.handle({"events": batch.events})
    assert (again.stored.inserted, again.stored.duplicates, again.dead) == (0, 4, [])
    assert await daily_snapshot(admin, batch.tenant) == before


async def test_invalid_event_is_dead_and_the_rest_stored(admin, batch, pool):
    bad = {**batch.events[1], "eventId": uuid7(), "page": "1"}
    outcome = await Writer(pool, DeadLetters()).handle({"events": batch.events + [bad]})
    assert outcome.stored.inserted == 4 and not outcome.split
    assert [d.event for d in outcome.dead] == [bad] and "page" in outcome.dead[0].reason


async def test_event_the_database_refuses_splits_the_batch(admin, batch, pool):
    # Passes the contract, but 1e39 does not fit the real column: the database refuses it.
    bad = fixture("search.website-v2")
    bad.update(tenantId=batch.tenant, eventId=uuid7(), requestId=uuid7(), parentRequestId=None, refinementType=None)
    bad["searchId"] = bad["eventId"]
    bad["place"]["distance"] = 1e39
    outcome = await Writer(pool, DeadLetters()).handle({"events": batch.events + [bad]})
    assert outcome.split
    assert outcome.stored.inserted == 4
    assert [d.event["eventId"] for d in outcome.dead] == [bad["eventId"]]
    assert "database" in outcome.dead[0].reason
    assert await count(admin, "SELECT count(*) FROM analytics.search_events WHERE tenant_id = %s", batch.tenant) == 3


class Job:
    def __init__(self, data, job_id="it-1"):
        self.id = job_id
        self.data = data


def flaky_store(monkeypatch, fail):
    """Replaces store_events with one that raises fail(call number, events) when it returns
    an exception, else stores."""
    import analytics_writer.writer as writer_module

    real = writer_module.store_events
    calls = {"n": 0}

    async def store(conn, events):
        calls["n"] += 1
        error = fail(calls["n"], events)
        if error:
            raise error
        return await real(conn, events)

    monkeypatch.setattr(writer_module, "store_events", store)
    monkeypatch.setattr(writer_module, "PAUSE_MAX_SECONDS", 0)
    return calls


async def test_outage_is_retried(admin, batch, pool, monkeypatch):
    calls = flaky_store(monkeypatch, lambda n, _: psycopg.OperationalError("connection lost") if n <= 2 else None)
    result = await Writer(pool, DeadLetters()).process(Job({"events": batch.events}))
    assert result == {"inserted": 4, "duplicates": 0, "dead": 0}
    assert calls["n"] == 3


async def test_outage_gives_up_after_the_tries(pool, batch, monkeypatch):
    import analytics_writer.writer as writer_module

    calls = flaky_store(monkeypatch, lambda n, _: psycopg.OperationalError("connection lost"))
    with pytest.raises(psycopg.OperationalError):
        await Writer(pool, DeadLetters()).process(Job({"events": batch.events}))
    assert calls["n"] == writer_module.TRIES


async def test_stopping_writer_gives_the_job_back_at_once(pool, batch, monkeypatch):
    calls = flaky_store(monkeypatch, lambda n, _: psycopg.OperationalError("connection lost"))
    writer = Writer(pool, DeadLetters())
    writer.stopping.set()
    with pytest.raises(psycopg.OperationalError):
        await writer.process(Job({"events": batch.events}))
    assert calls["n"] == 1


async def test_events_stored_before_a_failure_are_counted(admin, batch, pool, monkeypatch):
    # Stores the first chunk, then the job fails once on sending its dead letters.
    dead = DeadLetters()
    real_add, failed = dead.add, {"done": False}

    async def add(name, data, opts):
        if not failed["done"]:
            failed["done"] = True
            raise ConnectionError("redis lost")
        await real_add(name, data, opts)

    dead.add = add
    import analytics_writer.writer as writer_module
    monkeypatch.setattr(writer_module, "PAUSE_MAX_SECONDS", 0)
    bad = {**batch.events[1], "eventId": uuid7(), "page": "1"}
    result = await Writer(pool, dead).process(Job({"events": batch.events + [bad]}))
    assert result == {"inserted": 4, "duplicates": 4, "dead": 1}
    assert len(dead.added) == 1


async def test_an_event_psycopg_cannot_send_is_dead(admin, batch, pool, monkeypatch):
    # Stands for a value the contract missed: psycopg raises a ValueError, not a database error.
    target = batch.events[0]["eventId"]
    flaky_store(monkeypatch, lambda n, events: UnicodeEncodeError("utf-8", "x", 0, 1, "surrogates not allowed")
                if any(str(e.eventId) == target for e in events) else None)
    result = await Writer(pool, DeadLetters()).process(Job({"events": batch.events}))
    assert result == {"inserted": 3, "duplicates": 0, "dead": 1}


async def test_job_without_events_is_dead(pool):
    outcome = await Writer(pool, DeadLetters()).handle({"nope": 1})
    assert outcome.dead and "no events" in outcome.dead[0].reason


async def test_through_the_queue(admin, batch, pool):
    redis_url = os.environ["ANALYTICS_REDIS_URL"]
    name = f"analytics-events-it-{secrets.token_hex(4)}"
    events_queue = Queue(name, {"connection": redis_url})
    dead_queue = Queue(f"{name}-dead", {"connection": redis_url})
    bad = {**batch.events[0], "eventId": uuid7(), "surface": "kiosk"}
    try:
        # The options Norse-API uses, except removeOnComplete: kept here to read the result.
        job = await events_queue.add("events", {"events": batch.events + [bad]},
                                     {"attempts": 5, "backoff": {"type": "exponential", "delay": 1000},
                                      "removeOnComplete": False})
        worker = Worker(name, Writer(pool, dead_queue).process, {"connection": redis_url, "concurrency": 1})
        for _ in range(50):
            if await events_queue.getJobCounts("completed") == {"completed": 1}:
                break
            await asyncio.sleep(0.2)
        await worker.close()
        done = await events_queue.getJob(job.id)
        assert done.returnvalue == {"inserted": 4, "duplicates": 0, "dead": 1}
        dead = await dead_queue.getWaiting()
        assert [d.data["event"]["eventId"] for d in dead] == [bad["eventId"]]
        assert await daily_searches(admin, batch.tenant) == 3

        # The same job again (a retry): no new rows and the dead letter is not repeated.
        await Writer(pool, dead_queue).process(done)
        assert len(await dead_queue.getWaiting()) == 1
        assert await daily_searches(admin, batch.tenant) == 3
    finally:
        await events_queue.obliterate(force=True)
        await dead_queue.obliterate(force=True)
        await events_queue.close()
        await dead_queue.close()
