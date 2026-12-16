from prometheus_client import Counter, Gauge

EVENTS = Counter(
    "analytics_writer_events_total",
    "Events taken off the queue, by outcome: inserted, duplicate (already stored), dead (sent to the dead-letter queue).",
    ["outcome"],
)
JOBS = Counter(
    "analytics_writer_jobs_total",
    "Queue jobs, by outcome: stored, split (stored one event at a time after a data error), retried (one failed try; the writer tries again).",
    ["outcome"],
)
QUEUE_WAITING = Gauge("analytics_writer_queue_waiting_jobs", "Jobs waiting in analytics-events.")
QUEUE_LAG = Gauge(
    "analytics_writer_queue_lag_seconds",
    "Age of the oldest waiting job in analytics-events; 0 when none waits.",
)
QUEUE_FAILED = Gauge("analytics_writer_queue_failed_jobs", "Jobs in the failed list of analytics-events.")
DEAD_LETTERS = Gauge("analytics_writer_dead_letter_jobs", "Events waiting in analytics-events-dead.")
LAST_JOB = Gauge("analytics_writer_last_job_timestamp_seconds", "When the writer last finished a job.")

# Every label from the start, so dashboards show 0 rather than no series.
for _outcome in ("inserted", "duplicate", "dead"):
    EVENTS.labels(_outcome)
for _outcome in ("stored", "split", "retried"):
    JOBS.labels(_outcome)
