"""Runs the writer: python -m analytics_writer."""

import asyncio
import logging
import signal
import time

import psycopg
import redis.asyncio as redis
from bullmq import Queue, Worker
from prometheus_client import generate_latest
from psycopg_pool import AsyncConnectionPool

from . import metrics
from .config import Config
from .writer import Writer

log = logging.getLogger("analytics_writer")

DEAD_LETTERS_KEPT = 10_000  # older dead letters are removed, so Redis cannot fill up with them
HEALTH_CACHE_SECONDS = 5


async def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    config = Config.from_env()

    pool = AsyncConnectionPool(
        config.database_url,
        min_size=1,
        max_size=1,
        open=False,
        check=AsyncConnectionPool.check_connection,
        # prepare_threshold None: the insert text varies with the batch size, and a pooler in
        # transaction mode cannot keep prepared statements.
        kwargs={"autocommit": True, "prepare_threshold": None},
    )
    await pool.open()
    events_queue = Queue(config.events_queue, {"connection": config.redis_url})
    dead_queue = Queue(config.dead_queue, {"connection": config.redis_url})
    probe = redis.from_url(config.redis_url)

    writer = Writer(pool, dead_queue)
    # One job at a time: tables are written in a fixed order, so the aggregate triggers
    # cannot deadlock (analytics-db/README.md).
    worker = Worker(config.events_queue, writer.process, {"connection": config.redis_url, "concurrency": 1})
    worker.on("error", lambda error, *_: log.error("worker error: %s", error))

    last_check = {"at": 0.0, "ok": False}

    async def healthy() -> bool:
        # Checked at most every few seconds: each check opens a database connection.
        if time.monotonic() - last_check["at"] > HEALTH_CACHE_SECONDS:
            last_check.update(ok=await check(), at=time.monotonic())
        return last_check["ok"]

    async def check() -> bool:
        # Its own connection: the pool's only one is busy while a job waits on a lock.
        if not worker.running or worker.closed:
            log.error("health check failed: the worker loop is not running")
            return False
        try:
            await asyncio.wait_for(probe.ping(), 2)
            async with await psycopg.AsyncConnection.connect(config.database_url, connect_timeout=2) as conn:
                await asyncio.wait_for(conn.execute("SELECT 1"), 2)
            return True
        except Exception as error:
            log.error("health check failed: %r", error)
            return False

    server = await asyncio.start_server(
        lambda r, w: _serve_http(r, w, healthy), host="0.0.0.0", port=config.port
    )
    lag_task = asyncio.create_task(_watch_queues(events_queue, dead_queue))
    log.info("writer started: queue %s, http :%d", config.events_queue, config.port)

    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, stop.set)
    await stop.wait()

    log.info("stopping: finishing the current job")
    writer.stopping.set()
    try:
        await worker.close()
    finally:
        lag_task.cancel()
        server.close()
        await server.wait_closed()
        for close in (events_queue.close, dead_queue.close, probe.aclose, pool.close):
            try:
                await close()
            except Exception:
                log.exception("could not close cleanly")


async def _watch_queues(queue: Queue, dead_queue: Queue) -> None:
    while True:
        try:
            metrics.QUEUE_WAITING.set(await queue.getWaitingCount())
            metrics.QUEUE_FAILED.set(await queue.getFailedCount())
            dead = await dead_queue.getWaitingCount()
            if dead > DEAD_LETTERS_KEPT:
                for job in await dead_queue.getWaiting(0, dead - DEAD_LETTERS_KEPT - 1):
                    await job.remove()
                log.warning("removed %d oldest dead letters", dead - DEAD_LETTERS_KEPT)
                dead = DEAD_LETTERS_KEPT
            metrics.DEAD_LETTERS.set(dead)
            oldest = await queue.getWaiting(0, 0)
            metrics.QUEUE_LAG.set(max(0.0, time.time() - oldest[0].timestamp / 1000) if oldest else 0)
        except Exception:
            log.exception("could not read the queue lengths")
        await asyncio.sleep(15)


async def _serve_http(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, healthy) -> None:
    try:
        request_line = (await asyncio.wait_for(reader.readline(), 5)).decode("latin-1").split()
        for _ in range(100):
            if (await asyncio.wait_for(reader.readline(), 5)) in (b"\r\n", b"\n", b""):
                break
        path = request_line[1].split("?")[0] if len(request_line) > 1 else ""
        if path == "/metrics":
            status, body, kind = 200, generate_latest(), "text/plain; version=0.0.4"
        elif path == "/healthz":
            ok = await healthy()
            status, body, kind = (200 if ok else 503), (b"ok" if ok else b"unhealthy"), "text/plain"
        else:
            status, body, kind = 404, b"not found", "text/plain"
        reason = {200: "OK", 404: "Not Found", 503: "Service Unavailable"}[status]
        writer.write(
            f"HTTP/1.1 {status} {reason}\r\nContent-Type: {kind}\r\nContent-Length: {len(body)}\r\n"
            f"Connection: close\r\n\r\n".encode() + body
        )
        await writer.drain()
    except (TimeoutError, ConnectionError):
        pass
    finally:
        writer.close()


if __name__ == "__main__":
    asyncio.run(main())
