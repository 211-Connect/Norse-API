import { Span } from '@opentelemetry/api';
import { withSpan } from 'src/common/tracing/with-span';
import { Injectable } from '@nestjs/common';
import { TraceFlags, isSpanContextValid, trace } from '@opentelemetry/api';
import {
  Counter,
  Histogram,
  Registry,
  collectDefaultMetrics,
  register,
} from '@prometheus-io/client';
import {
  isPartialElasticsearchResult,
  noteDegraded,
} from '../common/degraded/degraded-scope';

const DURATION_BUCKETS_SECONDS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10,
];

// Histogram exemplars exist only in the OpenMetrics exposition, and the client
// refuses to build an exemplar-enabled metric on a Prometheus registry. Switch
// the process registry before any metric is created; MetricsController serves
// the matching content type from `register.contentType`.
register.setContentType(Registry.OPENMETRICS_CONTENT_TYPE);

/**
 * Trace id to attach as an exemplar label, or undefined when the active span
 * context is invalid or unsampled. Exemplars must not claim a trace that
 * Tempo will never store.
 */
function sampledTraceId(): string | undefined {
  const spanContext = trace.getActiveSpan()?.spanContext();
  if (!spanContext || !isSpanContextValid(spanContext)) return undefined;
  if ((spanContext.traceFlags & TraceFlags.SAMPLED) !== TraceFlags.SAMPLED) {
    return undefined;
  }
  return spanContext.traceId;
}

/** OpenMetrics exemplar labels for the active sampled span, if any. */
function exemplarLabels(): { trace_id: string } | undefined {
  const traceId = sampledTraceId();
  return traceId ? { trace_id: traceId } : undefined;
}

export type DownstreamOutcome = 'ok' | 'timeout' | 'error';

export type CacheName =
  | 'request-redis' // RequestCacheService (Redis)
  | 'v2-answer'
  | 'analytics-lru' // AnalyticsCacheService L1, in-process LRU
  | 'analytics-redis' // AnalyticsCacheService L2, app Redis
  | 'tenant-config-lru' // TenantConfigService in-process LRUs
  | 'tenant-config-redis' // TenantConfigService CMS Redis (DB 2, written by PayloadCMS)
  | 'tenant-config-app-redis' // TenantConfigService app-Redis fallback (Keycloak realm id only)
  | 'lineage-epoch' // LineageCache: writer lineage epochs, in process
  | 'lineage-redis'; // LineageCache: Value Provenance and Field Lineage answers, app Redis

export type EligibilitySignalStatus = 'ok' | 'error' | 'skipped';

export type CacheResult = 'hit' | 'miss' | 'coalesced' | 'get-error';

/**
 * Server-side time of a downstream call, read from its result, so a trace
 * separates the server's work from the network: Elasticsearch `took` (ms) and
 * an HTTP `Server-Timing` header (ml-broker: slot wait and model time). Both
 * hold durations only, never request text.
 */
function setResultTimings(span: Span, result: unknown): void {
  if (typeof result !== 'object' || result === null) return;
  const took = (result as { took?: unknown }).took;
  if (typeof took === 'number') {
    span.setAttribute('downstream.took_ms', took);
  }
  const headers = (result as { headers?: { get?: unknown } }).headers;
  if (typeof headers?.get === 'function') {
    const timing = (headers as Headers).get('server-timing');
    if (timing) {
      span.setAttribute('downstream.server_timing', timing.slice(0, 200));
    }
  }
}

@Injectable()
export class MetricsService {
  private readonly httpRequestsCounter: Counter<string>;
  private readonly httpDurationHistogram: Histogram<string>;
  private readonly downstreamRequestsCounter: Counter<string>;
  private readonly downstreamDurationHistogram: Histogram<string>;
  private readonly cacheRequestsCounter: Counter<string>;
  private readonly eligibilitySignalCounter: Counter<string>;

  private readonly crisisPoolCounter: Counter<string>;
  private readonly analyticsEventsCounter: Counter<string>;

  constructor() {
    collectDefaultMetrics({ register });

    this.httpRequestsCounter = this.createOrGetCounter({
      name: 'norse_http_requests_total',
      help: 'Total HTTP requests handled by this instance',
      labelNames: ['method', 'handler', 'status', 'tenant_id', 'domain'],
      registers: [register],
    });

    this.httpDurationHistogram = this.createOrGetHistogram({
      name: 'norse_http_request_duration_seconds',
      help: 'HTTP request duration in seconds',
      labelNames: ['method', 'handler'],
      buckets: DURATION_BUCKETS_SECONDS,
      enableExemplars: true,
      registers: [register],
    });

    this.downstreamRequestsCounter = this.createOrGetCounter({
      name: 'norse_downstream_requests_total',
      help: 'Total requests to downstream dependencies',
      labelNames: ['dependency', 'operation', 'outcome'],
      registers: [register],
    });

    this.downstreamDurationHistogram = this.createOrGetHistogram({
      name: 'norse_downstream_duration_seconds',
      help: 'Downstream request duration in seconds',
      labelNames: ['dependency', 'operation', 'outcome'],
      buckets: DURATION_BUCKETS_SECONDS,
      enableExemplars: true,
      registers: [register],
    });

    this.cacheRequestsCounter = this.createOrGetCounter({
      name: 'norse_cache_requests_total',
      help: 'Total cache accesses by result',
      labelNames: ['cache', 'result'],
      registers: [register],
    });

    this.eligibilitySignalCounter = this.createOrGetCounter({
      name: 'norse_eligibility_signal_total',
      help: 'v2 search eligibility signal outcomes: ok, error (failed or malformed), skipped (no text or AI off)',
      labelNames: ['status'],
      registers: [register],
    });

    this.crisisPoolCounter = this.createOrGetCounter({
      name: 'norse_crisis_pool_total',
      help: 'Crisis pin reads by path: graded pool or fallback to taxonomy pins',
      labelNames: ['path'],
      registers: [register],
    });

    this.analyticsEventsCounter = this.createOrGetCounter({
      name: 'norse_analytics_events_total',
      help: 'Analytics V2 events queued on analytics-events, dropped (Redis not configured, down or failing) or invalid (broke the contract, not queued)',
      labelNames: ['outcome'],
      registers: [register],
    });
  }

  recordAnalyticsEvents(
    outcome: 'queued' | 'dropped' | 'invalid',
    count: number,
  ): void {
    this.analyticsEventsCounter.inc({ outcome }, count);
  }

  /**
   * Exposes the OpenMetrics exposition of the global register (required for
   * exemplars). Used by MetricsController for GET /metrics (scrape mode).
   */
  getMetrics(): Promise<string> {
    return register.metrics();
  }

  getContentType(): string {
    return register.contentType;
  }

  /**
   * Records one handled HTTP request (called by MetricsInterceptor).
   */
  recordHttpRequest(
    method: string,
    handler: string,
    domain: string,
    status: string,
    tenantId: string,
    durationSeconds: number,
  ): void {
    this.httpRequestsCounter.inc({
      method,
      handler,
      status,
      tenant_id: tenantId,
      domain,
    });
    this.httpDurationHistogram.observe({
      labels: { method, handler },
      value: durationSeconds,
      exemplarLabels: exemplarLabels(),
    });
  }

  /**
   * Observes one downstream dependency call. Rethrows the original error.
   * The optional classifier maps a successful result to 'ok' or 'error'
   * (e.g. HTTP responses that resolve with a non-2xx status).
   */
  async observeDownstream<T>(
    dependency: string,
    operation: string,
    fn: () => Promise<T>,
    classifyResult?: (result: T) => DownstreamOutcome,
  ): Promise<T> {
    // One span per downstream call, named like the metric labels, so a trace
    // shows which call is which (several Elasticsearch calls share one URL).
    return withSpan(
      `${dependency} ${operation}`,
      async (span) => {
        const start = performance.now();
        try {
          const result = await fn();
          if (
            dependency === 'elasticsearch' &&
            isPartialElasticsearchResult(result)
          ) {
            noteDegraded();
          }
          const outcome: DownstreamOutcome = classifyResult
            ? classifyResult(result)
            : 'ok';
          span.setAttribute('downstream.outcome', outcome);
          setResultTimings(span, result);
          this.recordDownstream(dependency, operation, outcome, start);
          return result;
        } catch (err) {
          if (dependency === 'elasticsearch') noteDegraded();
          const outcome = this.downstreamOutcomeFromError(err);
          span.setAttribute('downstream.outcome', outcome);
          this.recordDownstream(dependency, operation, outcome, start);
          throw err;
        }
      },
      {
        'downstream.dependency': dependency,
        'downstream.operation': operation,
      },
    );
  }

  private downstreamOutcomeFromError(err: unknown): DownstreamOutcome {
    if (typeof err !== 'object' || err === null || !('name' in err)) {
      return 'error';
    }
    const { name } = err;
    return name === 'TimeoutError' || name === 'AbortError'
      ? 'timeout'
      : 'error';
  }

  /**
   * Records one cache access outcome.
   */
  recordCacheAccess(cache: CacheName, result: CacheResult): void {
    this.cacheRequestsCounter.inc({ cache, result });
  }

  recordCrisisPool(path: 'graded' | 'empty_pool' | 'error'): void {
    this.crisisPoolCounter.inc({ path });
  }

  recordEligibilitySignal(status: EligibilitySignalStatus): void {
    this.eligibilitySignalCounter.inc({ status });
  }

  private recordDownstream(
    dependency: string,
    operation: string,
    outcome: DownstreamOutcome,
    start: number,
  ): void {
    this.downstreamRequestsCounter.inc({ dependency, operation, outcome });
    this.downstreamDurationHistogram.observe({
      labels: { dependency, operation, outcome },
      value: (performance.now() - start) / 1000,
      exemplarLabels: exemplarLabels(),
    });
  }

  private createOrGetCounter(
    config: ConstructorParameters<typeof Counter>[0],
  ): Counter {
    const existingMetric = register.getSingleMetric(config.name);
    if (existingMetric instanceof Counter) {
      return existingMetric;
    }
    return new Counter(config);
  }

  private createOrGetHistogram(
    config: ConstructorParameters<typeof Histogram>[0],
  ): Histogram<string> {
    const existingMetric = register.getSingleMetric(config.name);
    if (existingMetric instanceof Histogram) {
      return existingMetric;
    }
    return new Histogram(config);
  }
}
