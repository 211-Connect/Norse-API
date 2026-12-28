import { releaseInfo } from '../release/release-info';

/**
 * The one parser for on/off env switches (David, PR #364). Case-insensitive,
 * no trim: `TRUE` and `true` are the same, `' true'` is a config error and
 * reads as the default. A switch that is on by default turns off only for
 * `false`; a switch that is off by default turns on only for `true`.
 */
/** A positive integer from the environment, or the fallback when unset or invalid. */
export function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export function envFlag(
  value: string | undefined | null,
  defaultOn: boolean,
): boolean {
  const v = typeof value === 'string' ? value.toLowerCase() : undefined;
  return defaultOn ? v !== 'false' : v === 'true';
}

export default () => ({
  port: parseInt(process.env.PORT, 10) || 8080,
  logLevel: process.env.LOG_LEVEL || 'warn',
  // Set at image build time (Dockerfile ARGs); read through releaseInfo(),
  // which reports `unknown` when unset. See src/common/release/release-info.ts.
  release: releaseInfo(),
  MAPBOX_API_KEY: process.env.MAPBOX_API_KEY,
  MONGODB_URI: process.env.MONGODB_URI,
  REDIS_URL: process.env.REDIS_URL,
  CMS_REDIS_URL: process.env.CMS_REDIS_URL,
  rateLimit: {
    ttl: parseInt(process.env.RATE_LIMIT_TTL_SECONDS, 10) || 60, // 60 seconds
    limit: parseInt(process.env.RATE_LIMIT_MAX, 10) || 60, // 60 request per minute
  },
  internalApiKey: process.env.INTERNAL_API_KEY || '',
  ARCJET_KEY: process.env.ARCJET_KEY,
  METRICS_ENDPOINT_ENABLED: ['true', '1', 'yes', 'on'].includes(
    (process.env.PROMETHEUS_METRICS_ENDPOINT_ENABLED ?? '')
      .trim()
      .toLowerCase(),
  ),
  METRICS_TOKEN: process.env.PROMETHEUS_METRICS_TOKEN || '',
  EMBEDDING_BASE_URL: process.env.EMBEDDING_BASE_URL,
  EMBEDDING_MODEL: process.env.EMBEDDING_MODEL,
  // Limit on each request-Redis call and on the hybrid alias check; default in
  // src/common/services/cache/request-cache-limit.ts.
  REQUEST_CACHE_LIMIT_ENABLED: process.env.REQUEST_CACHE_LIMIT_ENABLED,
  // Need boost on hybrid search (ISS-2745); on unless `false` (any case; read by envFlag).
  NEED_BOOST_ENABLED: process.env.NEED_BOOST_ENABLED,
  URGENCY_BOOST_ENABLED: process.env.URGENCY_BOOST_ENABLED,
  // One switch for all /v2/search routes (ISS-2499); on only for the exact string `true`.
  V2_SEARCH_ENABLED: process.env.V2_SEARCH_ENABLED,
  // Far pinned service ranks behind two near results in v2; on only for `true` (envFlag).
  V2_PIN_LOCALITY: process.env.V2_PIN_LOCALITY,
  // Distance as a 0-1 score added to the fused score when a place is given (fusion hybrid); on unless `false` (envFlag).
  V2_FUSION_HYBRID: process.env.V2_FUSION_HYBRID,
  // Area searches rank by miles from the region outline; on unless `false` (envFlag).
  V2_REGION_DISTANCE: process.env.V2_REGION_DISTANCE,
  // Timeout of the /v2/search classify call, in ms (integer; default 1000).
  V2_CLASSIFY_TIMEOUT_MS: process.env.V2_CLASSIFY_TIMEOUT_MS,
  // Own sockets and a limit for the Elasticsearch calls of /v2; default in
  // src/common/elasticsearch/v2-isolation.ts.
  ELASTIC_V2_ISOLATION_ENABLED: process.env.ELASTIC_V2_ISOLATION_ENABLED,
  ML_BROKER_BASE_URL: process.env.ML_BROKER_BASE_URL,
  ML_BROKER_API_KEY: process.env.ML_BROKER_API_KEY,
  // Optional: v1 /ai-search (needs-classification) uses this broker instead of
  // ML_BROKER_BASE_URL / ML_BROKER_API_KEY. Each falls back to the shared one
  // when unset or empty. /v2/search never reads these two.
  ML_BROKER_V1_BASE_URL: process.env.ML_BROKER_V1_BASE_URL,
  ML_BROKER_V1_API_KEY: process.env.ML_BROKER_V1_API_KEY,
  OPENCAGE_API_KEY: process.env.OPENCAGE_API_KEY,
  umami: {
    apiUrl: process.env.UMAMI_API_URL || '',
    apiKey: process.env.UMAMI_API_KEY || '',
  },
  analytics: {
    cache: {
      responseLruMax:
        parseInt(process.env.ANALYTICS_RESPONSE_LRU_MAX, 10) || 500,
      configLruMax: parseInt(process.env.ANALYTICS_CONFIG_LRU_MAX, 10) || 1000,
      sessionTtlMs:
        parseInt(process.env.ANALYTICS_SESSION_CACHE_TTL_MS, 10) || 60_000,
      l1Enabled: process.env.ANALYTICS_L1_CACHE_ENABLED !== 'false',
    },
    v2Enabled: envFlag(process.env.ANALYTICS_V2_ENABLED, true),
    redisUrl: process.env.ANALYTICS_REDIS_URL || '',
    // Dev only (ISS-2921): trust Norse's context headers without the gateway's
    // x-connect211-consumer: norse-web. On only for `true` (any case), and only
    // with NODE_ENV=development (AnalyticsContextMiddleware).
    trustContextHeaders: envFlag(
      process.env.ANALYTICS_TRUST_CONTEXT_HEADERS,
      false,
    ),
    // visit_link (ISS-3178): `<version>:<hex key>` pairs and the active version. Secret: never logged.
    visitorHmacKeys: process.env.ANALYTICS_VISITOR_HMAC_KEYS || '',
    visitorHmacKeyVersion: process.env.ANALYTICS_VISITOR_HMAC_KEY_VERSION || '',
  },
  // Lineage resolution (ADR 0039, docs/internal-lineage.md). Snowflake: key-pair in
  // production (SNOWFLAKE_PRIVATE_KEY, PEM or base64); a password only for local runs.
  lineage: {
    snowflake: {
      account: process.env.SNOWFLAKE_ACCOUNT || '',
      username: process.env.SNOWFLAKE_USERNAME || '',
      privateKey: process.env.SNOWFLAKE_PRIVATE_KEY || '',
      privateKeyPassphrase: process.env.SNOWFLAKE_PRIVATE_KEY_PASSPHRASE || '',
      password: process.env.SNOWFLAKE_PASSWORD || '',
      role: process.env.SNOWFLAKE_ROLE || '',
      warehouse: process.env.SNOWFLAKE_WAREHOUSE || '',
    },
    eventsDatabase: process.env.LINEAGE_EVENTS_DATABASE || 'openlineage',
    // Longest any shared lineage work (a cell, an epoch, Field Lineage) may run before its
    // callers get Lineage Unavailable and the next caller starts fresh. Under the gateway's 60 s.
    workDeadlineMs: positiveInt(process.env.LINEAGE_WORK_DEADLINE_MS, 30_000),
    // Priority lanes for the reader's Snowflake queries (ISS-3000). slots is also the pool size.
    lanes: {
      requests: {
        interactive: positiveInt(process.env.LINEAGE_INTERACTIVE_REQUESTS, 4),
        bulk: positiveInt(process.env.LINEAGE_BULK_REQUESTS, 1),
      },
      slots: positiveInt(process.env.LINEAGE_SNOWFLAKE_SLOTS, 4),
      queue: {
        interactive: positiveInt(process.env.LINEAGE_INTERACTIVE_QUEUE, 50),
        bulk: positiveInt(process.env.LINEAGE_BULK_QUEUE, 100),
      },
      // Well under the gateway's timeout, so the 429 reaches the caller.
      maxWaitMs: positiveInt(process.env.LINEAGE_QUEUE_WAIT_MS, 5_000),
      retryAfterSeconds: positiveInt(
        process.env.LINEAGE_RETRY_AFTER_SECONDS,
        10,
      ),
    },
  },
  permissionsSideChannelUrl:
    process.env.PERMISSIONS_SIDECHANNEL_BASE_URL || 'http://unkey-auth:8081',
});

export function validateConfiguration(
  environment: Record<string, unknown>,
): Record<string, unknown> {
  const apiKey = environment.UMAMI_API_KEY;
  if (typeof apiKey !== 'string' || !apiKey.trim()) {
    throw new Error('UMAMI_API_KEY is required');
  }
  return environment;
}
