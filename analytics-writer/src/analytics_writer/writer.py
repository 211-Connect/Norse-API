"""One queue job: a batch of events from Norse-API ({"events": [...]})."""

import asyncio
import logging
import time
from dataclasses import dataclass, field
from typing import Any, Protocol

import psycopg
from psycopg_pool import AsyncConnectionPool

from . import metrics
from .contract import Event, InvalidEvent, parse_event
from .store import Stored, store_events

log = logging.getLogger(__name__)

CHUNK = 50  # events per transaction; Norse-API sends at most 50 per job
TRIES = 8  # tries per job inside the writer before BullMQ gets the error
PAUSE_MAX_SECONDS = 60


def is_event_error(error: Exception) -> bool:
    """An error caused by the data of the events, which no retry can fix: the database refuses
    a value (classes 22, 23, 54) or psycopg cannot send it (e.g. text that is not valid UTF-8).
    Anything else (connection lost, database restarting, a missing grant) may pass on a retry."""
    return isinstance(
        error,
        (psycopg.DataError, psycopg.IntegrityError, psycopg.errors.ProgramLimitExceeded, ValueError, TypeError),
    )


class DeadLetters(Protocol):
    async def add(self, name: str, data: Any, opts: dict) -> Any: ...


@dataclass
class Dead:
    event: Any
    reason: str


@dataclass
class Outcome:
    stored: Stored = field(default_factory=Stored)
    dead: list[Dead] = field(default_factory=list)
    split: bool = False


class Writer:
    def __init__(self, pool: AsyncConnectionPool, dead_letters: DeadLetters):
        self.pool = pool
        self.dead_letters = dead_letters
        self.stopping = asyncio.Event()

    async def process(self, job: Any, token: str | None = None) -> dict:
        """BullMQ processor.

        An error in the events' data is handled inside: the batch is split and the refused event
        goes to the dead-letter queue. Any other error is retried here up to TRIES times, with
        pauses from 1 s to 60 s (about 4 minutes in all), so a short outage does not use up the
        job's BullMQ attempts. After that, or when the writer stops, the error goes to BullMQ,
        which retries the job with its own attempts and then keeps it in the failed list.
        A retry is safe: stored events come back as duplicates, dead letters keep their ids.
        """
        stored = Stored()  # across tries, so events stored before a failure are counted
        pause = 1
        for attempt in range(1, TRIES + 1):
            try:
                outcome = await self.handle(job.data, stored)
                await self._send_dead(job, outcome.dead)
                break
            except Exception:
                metrics.JOBS.labels("retried").inc()
                if attempt == TRIES or self.stopping.is_set():
                    log.exception("job %s failed %d times, leaving it to BullMQ", job.id, attempt)
                    raise
                log.exception("job %s failed, try %d of %d, next in %d s", job.id, attempt, TRIES, pause)
                try:
                    await asyncio.wait_for(self.stopping.wait(), pause)
                except TimeoutError:
                    pass
                pause = min(pause * 2, PAUSE_MAX_SECONDS)

        metrics.EVENTS.labels("inserted").inc(stored.inserted)
        metrics.EVENTS.labels("duplicate").inc(stored.duplicates)
        metrics.EVENTS.labels("dead").inc(len(outcome.dead))
        metrics.JOBS.labels("split" if outcome.split else "stored").inc()
        metrics.LAST_JOB.set(time.time())
        return {"inserted": stored.inserted, "duplicates": stored.duplicates, "dead": len(outcome.dead)}

    async def _send_dead(self, job: Any, dead: list[Dead]) -> None:
        for i, item in enumerate(dead):
            # The id makes a retried job's dead letters replace, not repeat, the first ones.
            await self.dead_letters.add(
                "dead",
                {"event": item.event, "reason": item.reason, "jobId": str(job.id)},
                {"jobId": f"{job.id}-{i}"},
            )
        if dead:
            reasons = sorted({d.reason for d in dead})
            log.warning("job %s: %d events sent to the dead-letter queue: %s", job.id, len(dead), reasons[:3])

    async def handle(self, data: Any, stored: Stored | None = None) -> Outcome:
        """Stores the job's events. Adds what this try stored to `stored`; Outcome.stored has the
        same totals."""
        outcome = Outcome(stored=stored if stored is not None else Stored())
        raw_events = data.get("events") if isinstance(data, dict) else None
        if not isinstance(raw_events, list):
            outcome.dead.append(Dead(data, "job data has no events list"))
            return outcome

        events: list[tuple[Any, Event]] = []
        for raw in raw_events:
            try:
                events.append((raw, parse_event(raw)))
            except InvalidEvent as error:
                outcome.dead.append(Dead(raw, error.reason))

        async with self.pool.connection() as conn:
            for start in range(0, len(events), CHUNK):
                chunk = events[start : start + CHUNK]
                try:
                    self._add(outcome.stored, await store_events(conn, [e for _, e in chunk]))
                    continue
                except Exception as error:
                    if not is_event_error(error):
                        raise
                    # One event the database refuses must not block the others: store one by one.
                    log.warning("batch refused (%s), storing events one by one", _describe(error))
                    outcome.split = True
                for raw, event in chunk:
                    try:
                        self._add(outcome.stored, await store_events(conn, [event]))
                    except Exception as error:
                        if not is_event_error(error):
                            raise
                        outcome.dead.append(Dead(raw, _describe(error)))
        return outcome

    @staticmethod
    def _add(total: Stored, one: Stored) -> None:
        total.inserted += one.inserted
        total.duplicates += one.duplicates


def _describe(error: Exception) -> str:
    """The reason kept for a refused event: never the database's detail, which shows the row."""
    if isinstance(error, psycopg.Error):
        return f"database {error.sqlstate}: {error.diag.message_primary}"
    return f"{type(error).__name__}: {str(error)[:200]}"
