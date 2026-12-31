import {
  INestApplication,
  Logger,
  MiddlewareConsumer,
  Module,
  NestModule,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import {
  cacheHitSearchEvent as cacheHit,
  INGEST_TEST_TENANT as TENANT,
} from '../../../common/testing/analytics-events';
import { GatewayIdentityGuard } from '../../../auth/gateway/gateway-identity.guard';
import { GatewayPermissionsGuard } from '../../../auth/gateway/gateway-permissions.guard';
import { PermissionsSideChannelService } from '../../../auth/gateway/permissions-side-channel.service';
import { TenantScopeGuard } from '../../../auth/gateway/tenant-scope.guard';
import { configureHttp } from '../../../common/http/configure-http';
import { TenantMiddleware } from '../../../common/middleware/TenantMiddleware';
import { AnalyticsEventQueue } from '../queue/analytics-event-queue.service';
import { SearchPlaceService } from '../events/search-place.service';
import { GeocodingModule } from '../../../geocoding/geocoding.module';
import { GeocodingService } from '../../../geocoding/geocoding.service';
import { RegionService, RegionServiceModule } from '../../../region/internal';

/** Stands in for GeocodingModule (OpenCage, Redis cache, regions): place is stubbed below. */
@Module({
  providers: [{ provide: GeocodingService, useValue: {} }],
  exports: [GeocodingService],
})
class StubGeocodingModule {}

/** Stands in for RegionServiceModule (Elasticsearch): place is stubbed below. */
@Module({
  providers: [{ provide: RegionService, useValue: {} }],
  exports: [RegionService],
})
class StubRegionServiceModule {}
import { AnalyticsIngestController } from './analytics-ingest.controller';
import { AnalyticsIngestModule } from './analytics-ingest.module';
import { INGEST_BATCH_MAX } from './dto/ingest-events.dto';

const PATH = '/analytics/v2/events';

describe('POST /analytics/v2/events (ISS-2926)', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  let app: INestApplication;
  let debug: jest.SpyInstance;

  async function start(trustContextHeaders = false) {
    @Module({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => ({ analytics: { trustContextHeaders } })],
        }),
        AnalyticsIngestModule,
      ],
      // The global gateway guards, in AppModule's order. The norse-web key
      // holds no tenant slug: @NotTenantScoped() must let it through.
      providers: [
        {
          provide: PermissionsSideChannelService,
          useValue: { resolveSlugs: async () => [] },
        },
        { provide: APP_GUARD, useClass: GatewayIdentityGuard },
        { provide: APP_GUARD, useClass: GatewayPermissionsGuard },
        { provide: APP_GUARD, useClass: TenantScopeGuard },
      ],
    })
    class TestModule implements NestModule {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(TenantMiddleware).forRoutes(AnalyticsIngestController);
      }
    }
    const moduleRef = await Test.createTestingModule({
      imports: [TestModule],
    })
      .overrideProvider(AnalyticsEventQueue)
      .useValue({ enqueue: () => undefined })
      .overrideModule(GeocodingModule)
      .useModule(StubGeocodingModule)
      .overrideModule(RegionServiceModule)
      .useModule(StubRegionServiceModule)
      .overrideProvider(SearchPlaceService)
      .useValue({ place: async () => null, userPlace: async () => null })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    // As in main.ts.
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: false,
        forbidNonWhitelisted: false,
      }),
    );
    configureHttp(app);
    await app.init();
  }

  /** Posts, then lets the events recorded after the response settle. */
  const post = async (body: object, headers: Record<string, string>) => {
    const res = await request(app.getHttpServer())
      .post(PATH)
      .set(headers)
      .send(body);
    await settle();
    return res;
  };

  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  const fromNorse = {
    'x-connect211-consumer': 'norse-web',
    'x-tenant-id': TENANT,
  };

  const gatewayIdentity = {
    'x-connect211-identity-external-id': 'norse',
    'x-connect211-key-id': 'key_norse_web',
  };

  const logged = () =>
    debug.mock.calls.filter(([m]) =>
      String(m).startsWith('[analytics-event] {'),
    );

  beforeEach(() => {
    debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(async () => {
    process.env.NODE_ENV = originalNodeEnv;
    jest.restoreAllMocks();
    await app?.close();
  });

  describe('gateway', () => {
    beforeEach(() => start());

    it('accepts and logs a valid batch from norse-web with 202 and nothing rejected', async () => {
      const res = await post({ events: [cacheHit(), cacheHit()] }, fromNorse);
      expect(res.status).toBe(202);
      expect(res.body).toEqual({ rejected: [] });
      expect(logged()).toHaveLength(2);
    });

    it('records the good events of a batch with 202, listing the ones left out', async () => {
      const res = await post(
        { events: [cacheHit(), cacheHit({ page: '1' })] },
        fromNorse,
      );
      expect(res.status).toBe(202);
      expect(res.body.rejected.length).toBeGreaterThan(0);
      for (const problem of res.body.rejected) {
        expect(problem).toMatch(/^events\[1\]\.page: /);
      }
      expect(logged()).toHaveLength(1);
    });

    it('accepts a gateway-authenticated request from norse-web', async () => {
      const res = await post(
        { events: [cacheHit()] },
        { ...fromNorse, ...gatewayIdentity },
      );
      expect(res.status).toBe(202);
      expect(logged()).toHaveLength(1);
    });

    it('accepts x-tenant-id in upper case', async () => {
      const res = await post(
        { events: [cacheHit()] },
        { ...fromNorse, 'x-tenant-id': TENANT.toUpperCase() },
      );
      expect(res.status).toBe(202);
    });

    it('rejects a body over 100 KB with 413', async () => {
      const res = await post(
        { events: [cacheHit({ query: 'x'.repeat(100 * 1024) })] },
        fromNorse,
      );
      expect(res.status).toBe(413);
      expect(logged()).toHaveLength(0);
    });

    it('accepts userCoordinates and records the event (ISS-3169)', async () => {
      const res = await post(
        { events: [cacheHit({ userCoordinates: [-122.27, 37.8] })] },
        fromNorse,
      );
      expect(res.status).toBe(202);
      expect(logged()).toHaveLength(1);
    });

    it.each([
      [
        'userCoordinates that are not a [lng, lat] pair',
        { userCoordinates: [1] },
        'events[0].userCoordinates',
      ],
      [
        'a resolved userPlace (only Norse-API resolves it)',
        { userPlace: { zip: '94612' } },
        'events[0].userPlace',
      ],
    ])('rejects %s with 400', async (_name, overrides, field) => {
      const res = await post({ events: [cacheHit(overrides)] }, fromNorse);
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain(field);
      expect(logged()).toHaveLength(0);
    });

    it('rejects a bad nested object with 400, naming the field', async () => {
      const res = await post(
        {
          events: [
            cacheHit({
              needs: [{ code: 'N-FOD', state: 'asked', source: 'nonsense' }],
            }),
          ],
        },
        fromNorse,
      );
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('events[0].needs.0.source');
      expect(logged()).toHaveLength(0);
    });

    it('answers on /v1 too', async () => {
      const res = await request(app.getHttpServer())
        .post(`/v1${PATH}`)
        .set(fromNorse)
        .send({ events: [cacheHit()] });
      expect(res.status).toBe(202);
      await settle();
      expect(logged()).toHaveLength(1);
    });

    it.each([
      ['another consumer', { 'x-connect211-consumer': 'partner-app' }],
      ['no consumer', {}],
    ])('rejects %s with 403', async (_name, consumer) => {
      const res = await post(
        { events: [cacheHit()] },
        { 'x-tenant-id': TENANT, ...consumer },
      );
      expect(res.status).toBe(403);
      expect(logged()).toHaveLength(0);
    });

    it('rejects an event for another tenant with 403', async () => {
      const res = await post(
        {
          events: [
            cacheHit({ tenantId: '00000000-0000-4000-8000-000000000000' }),
          ],
        },
        fromNorse,
      );
      expect(res.status).toBe(403);
      expect(logged()).toHaveLength(0);
    });

    it('rejects a missing x-tenant-id with 400', async () => {
      const res = await post(
        { events: [cacheHit()] },
        { 'x-connect211-consumer': 'norse-web' },
      );
      expect(res.status).toBe(400);
    });

    it.each([
      ['no events', { events: [] }],
      ['no events key', {}],
      [
        'too many events',
        {
          events: Array.from({ length: INGEST_BATCH_MAX + 1 }, () =>
            cacheHit(),
          ),
        },
      ],
      ['an event that is not an object', { events: ['search'] }],
      ['an unknown field', { events: [cacheHit({ latencyMs: 12 })] }],
      ['a resolved place', { events: [cacheHit({ place: { zip: '98901' } })] }],
    ])('rejects %s with 400', async (_name, body) => {
      const res = await post(body, fromNorse);
      expect(res.status).toBe(400);
      expect(logged()).toHaveLength(0);
    });
  });

  describe('dev switch', () => {
    it('lets any caller in with NODE_ENV=development', async () => {
      process.env.NODE_ENV = 'development';
      await start(true);
      const res = await post(
        { events: [cacheHit()] },
        { 'x-tenant-id': TENANT },
      );
      expect(res.status).toBe(202);
    });

    it('lets another consumer in with NODE_ENV=development, keeping its consumerId', async () => {
      process.env.NODE_ENV = 'development';
      await start(true);
      const res = await post(
        { events: [cacheHit()] },
        { 'x-tenant-id': TENANT, 'x-connect211-consumer': 'partner-app' },
      );
      expect(res.status).toBe(202);
      expect(String(logged()[0][0])).toContain('"consumerId":"partner-app"');
    });

    it('is ignored outside development', async () => {
      process.env.NODE_ENV = 'production';
      await start(true);
      const res = await post(
        { events: [cacheHit()] },
        { 'x-tenant-id': TENANT },
      );
      expect(res.status).toBe(403);
    });
  });
});
