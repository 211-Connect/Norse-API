import {
  MiddlewareConsumer,
  Module,
  NestModule,
  RequestMethod,
} from '@nestjs/common';
import { RedisWarmupService } from './common/services/cache/redis-warmup.service';
import { ArcjetModule, cloudflare } from '@arcjet/nest';
import { TracingShutdownService } from './common/lifecycle/tracing-shutdown.service';
import { AppController } from './app.controller';

import { AppService } from './app.service';
import { TaxonomyModule } from './taxonomy/taxonomy.module';
import { HealthModule } from 'src/health/health.module';
import { FavoriteModule } from 'src/favorite/favorite.module';
import { FavoriteListModule } from 'src/favorite-list/favorite-list.module';
import { SearchModule } from './search/search.module';
import { ShortUrlModule } from './short-url/short-url.module';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { buildLoggerOptions } from './common/logger/logger-config';
import configuration, {
  validateConfiguration,
} from './common/config/configuration';
import { createKeyv } from '@keyv/redis';
import { CacheModule } from '@nestjs/cache-manager';
import { V2ElasticScopeMiddleware } from './common/elasticsearch/v2-isolation';
import { ServiceProviderMiddleware } from './common/middleware/ServiceProviderMiddleware';
import {
  ApiVersionMiddleware,
  API_VERSION_MIDDLEWARE_ROUTES,
} from './common/middleware/ApiVersionMiddleware';
import { ResourceModule } from './resource/resource.module';
import { MongooseModule } from '@nestjs/mongoose';
import { TenantMiddleware } from './common/middleware/TenantMiddleware';
import { AnalyticsContextMiddleware } from './analytics/v2/context/analytics-context.middleware';
import { ANALYTICS_CONTEXT_CONTROLLERS } from './analytics/v2/context/analytics-context.routes';
import { LocaleMiddleware } from './common/middleware/LocaleMiddleware';
import { TaxonomyController } from './taxonomy/taxonomy.controller';
import { SearchController } from './search/search.controller';
import { V2SearchModule } from './v2/search/v2-search.module';
import { V2SearchController } from './v2/search/v2-search.controller';
import { ResourceController } from './resource/resource.controller';
import { FavoriteController } from './favorite/favorite.controller';
import { FavoriteListController } from './favorite-list/favorite-list.controller';
import { SuggestionModule } from './suggestion/suggestion.module';
import { SuggestionController } from './suggestion/suggestion.controller';
import { GeocodingModule } from './geocoding/geocoding.module';
import { RegionInternalModule } from './region/internal/region.module';
import { RegionPublicModule } from './region/public/region-public.module';
import { RegionPublicController } from './region/public/region-public.controller';
import { CmsConfigModule } from './cms-config/cms-config.module';
import { AreaMatchDeprecationInterceptor } from './common/interceptors/area-match-deprecation.interceptor';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { GatewayIdentityGuard } from './auth/gateway/gateway-identity.guard';
import { GatewayPermissionsGuard } from './auth/gateway/gateway-permissions.guard';
import { PermissionsSideChannelService } from './auth/gateway/permissions-side-channel.service';
import { TenantScopeGuard } from './auth/gateway/tenant-scope.guard';
import { CdnCacheControlInterceptor } from './common/interceptors/cdn-cache-control.interceptor';
import { MetricsModule } from './metrics/metrics.module';
import { MetricsInterceptor } from './metrics/metrics.interceptor';
import { AnalyticsModule } from './analytics/analytics.module';
import { AnalyticsIngestModule } from './analytics/v2/ingest/analytics-ingest.module';
import { AnalyticsIngestController } from './analytics/v2/ingest/analytics-ingest.controller';
import { BlockedTrafficInternalController } from './analytics/blocked-traffic-internal.controller';
import { CrawlerTrafficInternalController } from './analytics/crawler-traffic-internal.controller';
import { ResourceIdsInternalController } from './resource/resource-ids-internal.controller';
import { TaxonomyScorecardModule } from './taxonomy-scorecard/taxonomy-scorecard.module';
import { PrintableDirectoryController } from './printable-directory/printable-directory.controller';
import { PrintableDirectoryPublicController } from './printable-directory/printable-directory-public.controller';
import { PrintableDirectoryDeliveryController } from './printable-directory/printable-directory-delivery.controller';
import { PrintableDirectoryDeliveryInternalController } from './printable-directory/printable-directory-delivery-internal.controller';
import { PrintableDirectoryModule } from './printable-directory/printable-directory.module';
import { PrintableGuidePublicController } from './printable-guide/printable-guide-public.controller';
import { PrintableGuideModule } from './printable-guide/printable-guide.module';
import { OrganizationModule } from './organization/organization.module';
import { ServiceModule } from './service/service.module';
import { ServiceController } from './service/service.controller';
import { ServiceSearchInternalModule } from './service/internal/service-search.module';
import { LineageInternalModule } from './lineage/internal/lineage.module';
import { OrganizationController } from './organization/organization.controller';

const arcjetKey = configuration().ARCJET_KEY;

@Module({
  imports: [
    ConfigModule.forRoot({
      load: [configuration],
      isGlobal: true,
      validate: validateConfiguration,
    }),
    LoggerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) =>
        buildLoggerOptions(configService.get<string>('logLevel') ?? 'warn'),
    }),
    ...(arcjetKey
      ? [
          ArcjetModule.forRoot({
            isGlobal: true,
            key: arcjetKey,
            rules: [],
            proxies: [cloudflare()],
          }),
        ]
      : []),
    CmsConfigModule,
    MetricsModule,
    CacheModule.registerAsync({
      imports: [ConfigModule],
      useFactory: async (configService: ConfigService) => ({
        stores: [createKeyv(configService.get('REDIS_URL'))],
      }),
      inject: [ConfigService],
      isGlobal: true,
    }),
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: async (configService: ConfigService) => ({
        uri: configService.get('MONGODB_URI'),
      }),
      inject: [ConfigService],
    }),
    TaxonomyModule,
    SearchModule,
    V2SearchModule,
    ShortUrlModule,
    HealthModule,
    FavoriteModule,
    FavoriteListModule,
    ResourceModule,
    SuggestionModule,
    GeocodingModule,
    RegionInternalModule,
    RegionPublicModule,
    AnalyticsModule,
    AnalyticsIngestModule,
    TaxonomyScorecardModule,
    PrintableDirectoryModule,
    PrintableGuideModule,
    OrganizationModule,
    ServiceModule,
    ServiceSearchInternalModule,
    LineageInternalModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    RedisWarmupService,
    TracingShutdownService,
    { provide: APP_INTERCEPTOR, useClass: CdnCacheControlInterceptor },
    { provide: APP_INTERCEPTOR, useClass: MetricsInterceptor },
    { provide: APP_INTERCEPTOR, useClass: AreaMatchDeprecationInterceptor },
    // Gateway guard registration order matters (Nest runs global guards in registration order):
    // GatewayIdentityGuard resolves req.authMode first, so GatewayPermissionsGuard and TenantScopeGuard
    // (registered after it) can rely on it having already run.
    { provide: APP_GUARD, useClass: GatewayIdentityGuard },
    PermissionsSideChannelService,
    { provide: APP_GUARD, useClass: GatewayPermissionsGuard },
    { provide: APP_GUARD, useClass: TenantScopeGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // First, so a request refused here still carries the release header.
    consumer
      .apply(ApiVersionMiddleware)
      .forRoutes(API_VERSION_MIDDLEWARE_ROUTES);

    consumer.apply(ServiceProviderMiddleware).forRoutes({
      path: '*',
      method: RequestMethod.ALL,
    });

    consumer.apply(V2ElasticScopeMiddleware).forRoutes(V2SearchController);

    // Analytics V2 context for the search and resource_fetch events (ISS-2921).
    consumer
      .apply(AnalyticsContextMiddleware)
      .forRoutes(...ANALYTICS_CONTEXT_CONTROLLERS);

    consumer.apply(TenantMiddleware).forRoutes(
      TaxonomyController,
      SearchController,
      V2SearchController,
      ResourceController,
      ResourceIdsInternalController,
      FavoriteController,
      FavoriteListController,
      SuggestionController,
      PrintableDirectoryController,
      PrintableDirectoryPublicController,
      PrintableGuidePublicController,
      PrintableDirectoryDeliveryController,
      PrintableDirectoryDeliveryInternalController,
      BlockedTrafficInternalController,
      CrawlerTrafficInternalController,
      AnalyticsIngestController,
      OrganizationController,
      RegionPublicController,
      // Also enforces ?tenant_id= vs x-tenant-id consistency on a
      // CDN-cached route (cache keys on URL, ignoring Vary).
      ServiceController,
    );

    consumer.apply(LocaleMiddleware).forRoutes(
      TaxonomyController,
      SearchController,
      V2SearchController,
      ResourceController,
      FavoriteListController,
      SuggestionController,
      PrintableDirectoryController,
      PrintableDirectoryPublicController,
      PrintableGuidePublicController,
      PrintableDirectoryDeliveryInternalController,
      OrganizationController,
      // Checks ?locale= against accept-language on a CDN-cached route that
      // returns translations (the cache keys on URL, ignoring Vary).
      ServiceController,
    );
  }
}
