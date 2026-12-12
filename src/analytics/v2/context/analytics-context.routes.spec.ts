import {
  Controller,
  ExecutionContext,
  Get,
  INestApplication,
  Injectable,
  MiddlewareConsumer,
  Module,
  NestInterceptor,
  NestModule,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import { of } from 'rxjs';
import request from 'supertest';

import { ArcjetGuard } from '../../../common/guards/arcjet.guard';
import { configureHttp } from '../../../common/http/configure-http';
import { UsageMetricsService } from '../../../metrics/usage-metrics.service';
import { ResourceService } from '../../../resource/resource.service';
import { AiSearchService } from '../../../search/ai-search.service';
import { SearchService } from '../../../search/search.service';
import { V2SearchEnabledGuard } from '../../../v2/search/v2-search-enabled.guard';
import { V2SearchService } from '../../../v2/search/v2-search.service';
import { V2UrlMirrorsGuard } from '../../../v2/search/v2-url-mirrors.guard';
import { AnalyticsRequestContext } from './analytics-context';
import { AnalyticsContextMiddleware } from './analytics-context.middleware';
import { ANALYTICS_CONTEXT_CONTROLLERS } from './analytics-context.routes';
import { SearchEventService } from '../events/search-event.service';
import { ResourceFetchEventService } from '../events/resource-fetch-event.service';

// ESM-only, which ts-jest cannot load; ArcjetGuard is overridden below anyway.
jest.mock('@arcjet/nest', () => ({ ARCJET: 'ARCJET' }));

/** A controller outside ANALYTICS_CONTEXT_CONTROLLERS. */
@Controller('other')
class OtherController {
  @Get()
  get() {
    return {};
  }
}

/**
 * Records req.analyticsContext and answers at once: interceptors run after
 * middleware and guards but before pipes and the handler, so the real
 * controllers need no valid query and no working services.
 */
@Injectable()
class ProbeInterceptor implements NestInterceptor {
  static seen: (AnalyticsRequestContext | undefined)[] = [];

  intercept(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<Request>();
    ProbeInterceptor.seen.push(req.analyticsContext);
    return of({});
  }
}

describe('AnalyticsContextMiddleware routes (ISS-2921)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    @Module({
      controllers: [...ANALYTICS_CONTEXT_CONTROLLERS, OtherController],
      providers: [
        { provide: SearchService, useValue: {} },
        { provide: AiSearchService, useValue: {} },
        { provide: V2SearchService, useValue: {} },
        { provide: ResourceService, useValue: {} },
        { provide: UsageMetricsService, useValue: {} },
        { provide: SearchEventService, useValue: {} },
        { provide: ResourceFetchEventService, useValue: {} },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        { provide: APP_INTERCEPTOR, useClass: ProbeInterceptor },
      ],
    })
    class TestModule implements NestModule {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply(AnalyticsContextMiddleware)
          .forRoutes(...ANALYTICS_CONTEXT_CONTROLLERS);
      }
    }

    const allow = { canActivate: () => true };
    const moduleRef = await Test.createTestingModule({ imports: [TestModule] })
      .overrideGuard(ArcjetGuard)
      .useValue(allow)
      .overrideGuard(V2SearchEnabledGuard)
      .useValue(allow)
      .overrideGuard(V2UrlMirrorsGuard)
      .useValue(allow)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureHttp(app);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    ProbeInterceptor.seen = [];
  });

  const get = (path: string) =>
    request(app.getHttpServer())
      .get(path)
      .set('x-connect211-consumer', 'norse-web')
      .set('x-session-id', 'abc')
      .expect(200);

  it.each([
    '/search',
    '/v1/search',
    '/v2/search',
    '/resource/abc',
    '/v1/resource/abc',
    '/resource/original/abc',
    '/v1/resource/original/abc',
  ])('GET %s gets req.analyticsContext', async (path) => {
    await get(path);
    expect(ProbeInterceptor.seen).toEqual([
      expect.objectContaining({
        consumerId: 'norse-web',
        trusted: true,
        sessionId: 'abc',
      }),
    ]);
  });

  it('a route outside the list gets none', async () => {
    await get('/other');
    expect(ProbeInterceptor.seen).toEqual([undefined]);
  });
});
