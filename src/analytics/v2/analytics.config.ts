import { ConfigService } from '@nestjs/config';

/** The analytics V2 part of the `analytics` config section. */
export interface AnalyticsConfig {
  v2Enabled: boolean;
  redisUrl: string;
}

export function analyticsConfig(config: ConfigService): AnalyticsConfig {
  return {
    v2Enabled: config.get<boolean>('analytics.v2Enabled') ?? false,
    redisUrl: config.get<string>('analytics.redisUrl') ?? '',
  };
}

/**
 * ANALYTICS_TRUST_CONTEXT_HEADERS: trust Norse's context headers without the
 * gateway's `x-connect211-consumer: norse-web`. Deployed images run with
 * NODE_ENV=production and always sit behind the gateway, so the switch only
 * works in local development.
 */
export function trustContextHeadersWithoutGateway(config: ConfigService): {
  requested: boolean;
  trusted: boolean;
} {
  const requested =
    config.get<boolean>('analytics.trustContextHeaders') ?? false;
  return {
    requested,
    trusted: requested && process.env.NODE_ENV === 'development',
  };
}
