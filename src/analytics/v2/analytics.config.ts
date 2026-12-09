import { ConfigService } from '@nestjs/config';

/** The analytics V2 part of the `analytics` config section. */
export interface AnalyticsConfig {
  v2Enabled: boolean;
  redisUrl: string;
  databaseUrl: string;
}

export function analyticsConfig(config: ConfigService): AnalyticsConfig {
  return {
    v2Enabled: config.get<boolean>('analytics.v2Enabled') ?? false,
    redisUrl: config.get<string>('analytics.redisUrl') ?? '',
    databaseUrl: config.get<string>('analytics.databaseUrl') ?? '',
  };
}
