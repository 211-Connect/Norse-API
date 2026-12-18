import { Counter, Gauge, Registry } from '@prometheus-io/client';

/** The writer's own registry: the API's metrics are not in this process. */
export const registry = new Registry();
const registers = [registry];

export const events = new Counter({
  name: 'analytics_writer_events_total',
  help: 'Events taken off the queue, by outcome: inserted, duplicate (already stored), dead (sent to the dead-letter queue).',
  labelNames: ['outcome'] as const,
  registers,
});
export const jobs = new Counter({
  name: 'analytics_writer_jobs_total',
  help: 'Queue jobs, by outcome: stored, split (stored one event at a time after a data error), retried (a failed try: the queue is paused and the job tried again).',
  labelNames: ['outcome'] as const,
  registers,
});
// Job counts by state come from BullMQ (bullmq_job_count, appended on /metrics).
export const queueLag = new Gauge({
  name: 'analytics_writer_queue_lag_seconds',
  help: 'Age of the oldest job in analytics-events not stored yet (waiting, active or delayed); 0 when none.',
  registers,
});
export const deadLetters = new Gauge({
  name: 'analytics_writer_dead_letter_jobs',
  help: 'Events waiting in analytics-events-dead.',
  registers,
});
export const lastJob = new Gauge({
  name: 'analytics_writer_last_job_timestamp_seconds',
  help: 'When the writer last finished a job.',
  registers,
});

// Every label from the start, so dashboards show 0 rather than no series.
for (const outcome of ['inserted', 'duplicate', 'dead'])
  events.inc({ outcome }, 0);
for (const outcome of ['stored', 'split', 'retried']) jobs.inc({ outcome }, 0);
