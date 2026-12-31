import { Counter, Registry } from '@prometheus-io/client';

/** The writer's own registry: the API's metrics are not in this process. */
export const registry = new Registry();

export const events = new Counter({
  name: 'analytics_writer_events_total',
  help: 'Events of stored jobs, by outcome: inserted, duplicate (already stored, also by an earlier try of the same job).',
  labelNames: ['outcome'] as const,
  registers: [registry],
});

// Every label from the start, so dashboards show 0 rather than no series.
for (const outcome of ['inserted', 'duplicate']) events.inc({ outcome }, 0);
