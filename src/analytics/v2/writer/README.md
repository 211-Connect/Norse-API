# Analytics writer

Takes event batches off the BullMQ queue `analytics-events` (Norse-API puts them there) and stores
them in the analytics database (`analytics-db/`). A plain Node process of its own, built with
Norse-API but loading none of its Nest modules; the API does not run it. Ticket: ISS-2923.

## What it does with a job

A job is one batch, `{"events": [...]}`, of up to 50 events.

1. Picks each event's table by `event` and, on a search, `servedFrom`. It does not check the
   contract: Norse-API queues only events that pass it (`AnalyticsEventQueue.enqueueIfValid`, the ingest
   endpoint), and the database's types, NOT NULL and CHECK constraints refuse what still breaks
   it. Unknown fields are ignored, so a producer with a newer contract loses nothing. An event
   without a known `event` or `servedFrom` goes to `analytics-events-dead`.
2. Stores the events in one transaction, tables in a fixed order: `search_events`,
   `search_event_needs`, `resource_fetch_events`. `INSERT ... ON CONFLICT DO NOTHING` with no
   conflict target (the writer role may only INSERT), so a retried job adds nothing twice. The
   daily aggregates are filled by triggers in the database, not here.
3. If the database refuses the batch for its data (SQLSTATE classes 22, 23 and 54), stores the
   events one by one: the good ones are stored, the refused one goes to `analytics-events-dead`
   with the database's message (never its detail, which would show the row).
4. Any other error (database or Redis down, a missing grant) pauses the whole queue with
   BullMQ's rate limit (`worker.rateLimit`, then `Worker.RateLimitError`): the job goes back to
   the queue without using one of its attempts and is tried again after the pause, 1 s doubling
   to 60 s, back to 1 s after a stored job. This lasts as long as the outage; meanwhile
   `analytics_writer_queue_lag_seconds` grows, which is what to alert on. A retry is safe:
   stored events come back as duplicates and dead letters keep their ids.
5. A job without an `events` list fails at once (BullMQ's `UnrecoverableError`) and stays in
   the failed list.

One job at a time (`concurrency: 1`) and one replica: the fixed table order keeps the aggregate
triggers from deadlocking.

A cache-hit search must carry the fields of the search it shows (ISS-3068). Until Norse sends
them, the database refuses cache hits and they go to `analytics-events-dead`: deploy the writer
after ISS-3068.

## Dead letters and failed jobs

`analytics-events-dead` is a BullMQ queue nobody consumes: each job is
`{"event": ..., "reason": "...", "jobId": "<the original job>"}`, with the id
`<original job id>-<n>`. Look at them with `valkey-cli` or any BullMQ UI. The writer removes
dead letters older than 30 days (BullMQ's `clean`); `analytics_writer_dead_letter_jobs` shows
how many wait.

A job in the failed list of `analytics-events` (a job without events, or an error BullMQ itself
raised) is kept there by Norse-API's `removeOnFail` (last 10 000). Move it back with BullMQ's
`retryJobs({ state: 'failed' })` on that queue; storing it again is safe.

## HTTP

On `ANALYTICS_WRITER_PORT` (default 9464):

- `/healthz`: 200 when the worker loop runs and Redis and the database answer, else 503. It uses
  its own database connection, so a job waiting on a lock does not make it fail.
- `/metrics`: Prometheus. The writer's own: `analytics_writer_events_total{outcome=inserted|duplicate|dead}`,
  `analytics_writer_jobs_total{outcome=stored|split|retried}`,
  `analytics_writer_queue_lag_seconds` (age of the oldest job not stored yet: waiting, active
  or delayed), `analytics_writer_dead_letter_jobs`,
  `analytics_writer_last_job_timestamp_seconds`. Then BullMQ's for `analytics-events`
  (`Queue.exportPrometheusMetrics`): `bullmq_job_count{state=...}`,
  `bullmq_job_completed_total`, `bullmq_job_failed_total`.

## Local run

Needs `analytics-redis` and `analytics-db` from the repo's `compose.yaml` (`docker compose up -d`),
migrated (`analytics-db/README.md`).

```sh
cp src/analytics/v2/writer/.env.example src/analytics/v2/writer/.env   # once; git ignores .env
npm run build
npm run analytics-writer
```

It reads only its own `.env`, not the app's. It consumes the real `analytics-events` queue:
whatever Norse-API queued is stored.

## Tests

```sh
npx jest src/analytics/v2/writer                                  # unit tests
ANALYTICS_WRITER_IT=true npx jest src/analytics/v2/writer         # also against local Redis and database
```

The tests live in `__tests__/` (unlike the rest of the repo, where specs sit next to the code), their helpers in `testing/`. The integration tests use a new tenant and their own queue, and delete what they wrote.

## Deployment

The Norse-API image with another command: `node dist/analytics/v2/writer/main.js`.
Configuration by environment: `ANALYTICS_REDIS_URL`, `ANALYTICS_WRITER_DATABASE_URL` (role
`analytics_writer`), `ANALYTICS_WRITER_PORT`. Database calls time out (connect 10 s, statement
30 s), so a hung connection or a long lock wait is retried instead of stalling the queue.
On SIGTERM it finishes the current job and stops; a job that fails meanwhile goes back to the
queue when BullMQ finds it stalled (about 30 s).
