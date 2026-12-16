# Analytics writer

Takes event batches off the BullMQ queue `analytics-events` (Norse-API puts them there) and stores
them in the analytics database (`analytics-db/`). Python 3.12, a separate process with its own
image; Norse-API does not run it. Ticket: ISS-2923.

## What it does with a job

A job is one batch, `{"events": [...]}`, of up to 50 events.

1. Checks each event against the contract (`src/analytics_writer/contract.py`, mirroring
   Norse-API `src/analytics/contract`) and the limits the database enforces: query at most 500
   characters, integers within int4, no NUL in text, `searchId` equal to `eventId` on a search,
   `rank` only with `searchId`. A failing event goes to `analytics-events-dead` with the reason.
2. Stores the rest in one transaction, tables in a fixed order: `search_events`,
   `search_event_needs`, `resource_fetch_events`. `INSERT ... ON CONFLICT DO NOTHING` with no
   conflict target (the writer role may only INSERT), so a retried job adds nothing twice. The
   daily aggregates are filled by triggers in the database, not here.
3. If the database refuses the batch for its data (SQLSTATE classes 22 and 23), stores the events
   one by one: the good ones are stored, the refused one goes to `analytics-events-dead`.
4. An error in an event's data that the contract check missed (the database refuses a value,
   or psycopg cannot send it) is handled as in 3.
5. Any other error (database or Redis down, a missing grant) is logged and retried inside the
   writer: 8 tries with pauses from 1 s to 60 s, about 4 minutes. Then the error goes to
   BullMQ, which retries the job with its own 5 attempts (set by Norse-API) and finally keeps it
   in the failed list (see below). The queue waits meanwhile and
   `analytics_writer_queue_lag_seconds` grows. A retry is safe: stored events come back as
   duplicates and dead letters keep their ids.

Events are stored in transactions of at most 50. The reason kept for an event the database
refuses is the error's main message only, never its detail, which would show the row (the query).

One job at a time (`concurrency: 1`) and one replica: the fixed table order keeps the aggregate
triggers from deadlocking.

A cache-hit search must carry the fields of the search it shows (ISS-3068). Until Norse sends
them, cache hits go to `analytics-events-dead`: deploy the writer after ISS-3068.

## Dead letters

`analytics-events-dead` is a BullMQ queue nobody consumes: each job is
`{"event": ..., "reason": "...", "jobId": "<the original job>"}`, with the id
`<original job id>-<n>`. Look at them with `valkey-cli` or any BullMQ UI. The writer keeps the
newest 10 000 and removes older ones; `analytics_writer_dead_letter_jobs` shows how many wait.

A job that ends in the failed list of `analytics-events` (an outage longer than the writer's and
BullMQ's retries, or the writer stopped mid-job too often) is kept there by Norse-API's `removeOnFail` (last 10 000). Move it
back with BullMQ's `retryJobs` (`await Queue("analytics-events", ...).retryJobs({"state": "failed"})`);
storing it again is safe.

## HTTP

On `ANALYTICS_WRITER_PORT` (default 9464):

- `/healthz`: 200 when Redis and the database answer, else 503.
- `/metrics`: Prometheus. `analytics_writer_events_total{outcome=inserted|duplicate|dead}`,
  `analytics_writer_jobs_total{outcome=stored|split|retried}`, `analytics_writer_queue_waiting_jobs`,
  `analytics_writer_queue_lag_seconds` (age of the oldest waiting job),
  `analytics_writer_queue_failed_jobs`, `analytics_writer_dead_letter_jobs`,
  `analytics_writer_last_job_timestamp_seconds`.
- `/healthz` also fails when the worker loop has stopped. It uses its own database connection,
  so a job waiting on a lock does not make it fail.

## Local run

Needs `analytics-redis` and `analytics-db` from the repo's `compose.yaml` (`docker compose up -d`),
migrated (`analytics-db/README.md`), and [uv](https://docs.astral.sh/uv/).

```sh
cd analytics-writer
cp .env.example .env              # once; git ignores .env
uv sync
uv run --env-file .env python -m analytics_writer
```

It consumes the real `analytics-events` queue: whatever Norse-API queued is stored.

## Tests

```sh
uv run pytest                                                   # contract and rows
ANALYTICS_WRITER_IT=true uv run --env-file .env pytest          # also against local Redis and database
```

The integration tests use a new tenant and their own queue names, and delete what they wrote.
`tests/fixtures/contract-fixtures.json` is a copy of the payloads in Norse-API's
`contract.spec.ts`; after changing those, run `node scripts/export-fixtures.mjs`.

## Image

`docker build -t analytics-writer analytics-writer/`. Configuration by environment:
`ANALYTICS_REDIS_URL`, `ANALYTICS_WRITER_DATABASE_URL` (role `analytics_writer`),
`ANALYTICS_WRITER_PORT`. On SIGTERM it finishes the current job and stops. If that job is
failing (e.g. the database is down), it stops at once and the job goes back to BullMQ, using
one of its attempts.
