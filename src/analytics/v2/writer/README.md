# Analytics writer

Takes event batches off the BullMQ queue `analytics-events` (Norse-API puts them there) and stores
them in the analytics database (`analytics-db/`). A plain Node process of its own, built with
Norse-API but loading none of its Nest modules; the API does not run it. Ticket: ISS-2923.

## What it does with a job

A job is one batch, `{"events": [...]}`, of up to 50 events.

1. Puts each event in its table by `event`; an unknown `event` fails the job, since it would go
   to no table and be lost without a trace. It does not check the contract: the ingest endpoint
   checks Norse's events, producers' tests check the server-built ones, and the database's
   types, NOT NULL and CHECK constraints refuse what still breaks it. Unknown fields are
   ignored, so a producer with a newer contract loses nothing.
2. Stores the events in one transaction, tables in a fixed order: `search_events`,
   `search_event_needs`, `resource_fetch_events`, then the browser event tables
   `resource_interaction_events`, `ui_events`, `search_step_events` and `visit_links` (ISS-3171,
   no aggregates yet). The known event names come from `ANALYTICS_EVENT_NAMES` in the contract's
   constants file, a plain module with no Nest or DTO imports. `INSERT ... ON CONFLICT DO NOTHING` with no
   conflict target (the writer role may only INSERT), so a job stored again adds nothing twice.
   The daily aggregates are filled by triggers in the database, not here.

One job at a time (`concurrency: 1`) and one replica: the fixed table order keeps the aggregate
triggers from deadlocking.

## When a job fails

- **The data is wrong**: no `events` list, an event with an unknown `event`, or
  the database refuses a value (SQLSTATE classes 22, 23 and 54). No retry can fix that, so the
  job fails at once (BullMQ's `UnrecoverableError`) and nothing of it is stored.
- **Anything else** (database or Redis down, a missing grant): BullMQ tries the job again after
  1 s, doubling up to 60 s (the worker's `backoffStrategy`, `retryDelayMs`). Norse-API allows 60
  attempts, about an hour; after that the job fails. Trying again is safe: stored events come
  back as duplicates.
- **The writer is killed while storing a job** (SIGKILL): BullMQ finds the job stalled, about
  30 s later, and gives it back; after 10 stalls the job fails (`maxStalledCount`).

Failed jobs stay in the failed list of `analytics-events` (Norse-API's `removeOnFail` keeps the
last 10 000) and every failure is logged. Nothing takes them back by itself: after fixing the
cause, BullMQ's `retryJobs({ state: 'failed' })` puts them back to waiting.

## HTTP

On `ANALYTICS_WRITER_PORT` (default 9464):

- `/healthz`: 200 while the worker loop runs, else 503.
- `/metrics`, Prometheus: `analytics_writer_events_total{outcome=inserted|duplicate}`, then
  BullMQ's for `analytics-events` (`Queue.exportPrometheusMetrics`): `bullmq_job_count{state=...}`,
  `bullmq_job_completed_total`, `bullmq_job_failed_total`. Alert on a growing
  `bullmq_job_count{state="waiting"}` (the writer is behind or down) and on any failed job.

## Local run

`docker compose up -d --build` from the repo root starts it with `analytics-redis` and
`analytics-db`. It runs the pending migrations first. It consumes the real `analytics-events` queue: whatever Norse-API queued is stored.

To run it from the source instead, stop the container first (`docker compose stop
analytics-writer`): there must be one writer, and both use port 9464.

```sh
cp src/analytics/v2/writer/.env.example src/analytics/v2/writer/.env   # once; git ignores .env
npm run build
npm run analytics-writer
```

It reads only its own `.env`, not the app's (dbmate, when it runs the migrations, loads both).

## Tests

```sh
npx jest src/analytics/v2/writer                            # unit tests
ANALYTICS_WRITER_IT=true npx jest src/analytics/v2/writer   # also against local Redis and database
```

The tests live in `__tests__/` (unlike the rest of the repo, where specs sit next to the code),
their helpers in `testing/`. The integration tests use a new tenant and their own queue, and
delete what they wrote. They also store every contract fixture (`FIXTURES`), so a gap between
the contract classes and the database schema fails a test; known gaps are listed in
`REFUSED_BY_DATABASE`.

## Deployment

The Norse-API image with another command, one replica: `node dist/analytics/v2/writer/main.js`
(as `analytics-writer` in `compose.yaml`), so the writer is always the API's version. The image
has no health check of its own: probe `/healthz` (the compose file does it with `node -e fetch`).
Configuration by environment: `ANALYTICS_REDIS_URL`, `ANALYTICS_WRITER_DATABASE_URL` (role
`analytics_writer`), `ANALYTICS_WRITER_PORT`, and `ANALYTICS_MIGRATOR_DATABASE_URL` (role
`analytics_migrator`) to run the pending migrations at start (`analytics-db/README.md`, Deploy).

- **Slow start.** `/healthz` answers only after the migrations. Give the container time to start
  (Kubernetes: a `startupProbe`), so that a long migration is not killed and started again.
- **Redis.** Waiting and failed jobs live in `analytics-redis`, so it must keep its data:
  persistence on (`appendonly yes`) and no eviction (`maxmemory-policy noeviction`, which BullMQ
  requires anyway), as in `compose.yaml`.
- **Timeouts.** Database calls time out (connect 10 s, statement 30 s, query 35 s), so a hung
  connection or a long lock wait fails the try instead of stalling the queue.
- **Stopping.** On SIGTERM it finishes the current try and stops. One try takes at most about
  80 s (connect, query, ROLLBACK), so give the container a longer stop grace period (Kubernetes
  `terminationGracePeriodSeconds: 90`).
- **Order.** A cache-hit search must carry the fields of the search it shows (ISS-3068). Until
  Norse sends them, the database refuses cache hits and the jobs holding one fail: deploy the
  writer after ISS-3068.
- **Migrations first.** The writer names every column it fills, so an image that knows a new column
  fails on a database without it, and so does a batch holding a value the database does not know
  yet. Run `analytics-db/migrations` before the new image; to undo, roll back the image first.
