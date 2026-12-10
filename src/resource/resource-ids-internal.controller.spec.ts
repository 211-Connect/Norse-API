import {
  INestApplication,
  MiddlewareConsumer,
  Module,
  NestModule,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { configureHttp } from '../common/http/configure-http';
import { TenantMiddleware } from '../common/middleware/TenantMiddleware';
import { buildSwaggerConfig } from '../common/swagger/swagger-config';
import { withoutV1Duplicates } from '../common/swagger/setup-swagger';
import { ResourceIdsInternalController } from './resource-ids-internal.controller';
import { ResourceIdsService } from './resource-ids.service';

const INTERNAL_API_KEY = 'internal-key-for-tests';
const TENANT = '06f86a2b-c060-4374-8aca-3d70b280cb24';
const PAGE = {
  items: [{ id: 'sal-1', contentChangedAt: '2026-12-09T11:39:46.069Z' }],
  nextCursor: null,
};

const listPage = jest.fn();

/** Mounts the controller with the real guard and middleware, as AppModule does. */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: true,
      load: [() => ({ internalApiKey: INTERNAL_API_KEY })],
    }),
  ],
  controllers: [ResourceIdsInternalController],
  providers: [{ provide: ResourceIdsService, useValue: { listPage } }],
})
class TestModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(TenantMiddleware).forRoutes(ResourceIdsInternalController);
  }
}

describe('GET /internal/resources/ids', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [TestModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureHttp(app);
    app.useGlobalPipes(new ValidationPipe({ transform: true }));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    listPage.mockReset();
    listPage.mockResolvedValue(PAGE);
  });

  const get = (path: string) =>
    request(app.getHttpServer())
      .get(path)
      .set('x-internal-api-key', INTERNAL_API_KEY)
      .set('x-tenant-id', TENANT);

  it.each(['/internal/resources/ids', '/v1/internal/resources/ids'])(
    'GET %s returns one page for the header tenant',
    async (path) => {
      const res = await get(path).expect(200);
      expect(res.body).toEqual(PAGE);
      expect(listPage).toHaveBeenCalledWith(TENANT, {
        cursor: undefined,
        limit: undefined,
      });
    },
  );

  it('passes the cursor and a numeric limit through', async () => {
    await get('/internal/resources/ids?cursor=abc&limit=250').expect(200);
    expect(listPage).toHaveBeenCalledWith(TENANT, {
      cursor: 'abc',
      limit: 250,
    });
  });

  it('fails fast with 400 without x-tenant-id', async () => {
    await request(app.getHttpServer())
      .get('/internal/resources/ids')
      .set('x-internal-api-key', INTERNAL_API_KEY)
      .expect(400);
    expect(listPage).not.toHaveBeenCalled();
  });

  it('rejects a non-UUID x-tenant-id with 400', async () => {
    await request(app.getHttpServer())
      .get('/internal/resources/ids')
      .set('x-internal-api-key', INTERNAL_API_KEY)
      .set('x-tenant-id', 'wa211')
      .expect(400);
    expect(listPage).not.toHaveBeenCalled();
  });

  it.each([undefined, 'wrong-key'])(
    'refuses internal key %s with 401',
    async (key) => {
      const req = request(app.getHttpServer())
        .get('/internal/resources/ids')
        .set('x-tenant-id', TENANT);
      if (key) req.set('x-internal-api-key', key);
      await req.expect(401);
      expect(listPage).not.toHaveBeenCalled();
    },
  );

  it.each(['0', '10001', 'abc', '1.5'])(
    'rejects limit=%s with 400',
    async (limit) => {
      await get(`/internal/resources/ids?limit=${limit}`).expect(400);
      expect(listPage).not.toHaveBeenCalled();
    },
  );

  it('is published in the OpenAPI document with the internal key and tenant header', async () => {
    const document = withoutV1Duplicates(
      SwaggerModule.createDocument(app, buildSwaggerConfig()),
    );
    const op = document.paths['/internal/resources/ids']?.get;
    expect(op).toBeDefined();
    expect(op!.tags).toEqual(['Resource Ids (Internal)']);
    expect(op!.security).toEqual([{ 'x-internal-api-key': [] }]);
    const params = (op!.parameters ?? []) as Array<{
      name: string;
      in: string;
      required?: boolean;
    }>;
    expect(params).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'x-tenant-id',
          in: 'header',
          required: true,
        }),
        expect.objectContaining({
          name: 'cursor',
          in: 'query',
          required: false,
        }),
        expect.objectContaining({
          name: 'limit',
          in: 'query',
          required: false,
        }),
      ]),
    );
    const schemas = document.components!.schemas! as Record<
      string,
      {
        required?: string[];
        properties: Record<string, { nullable?: boolean }>;
      }
    >;
    expect(schemas.ResourceIdPageDto.required).toEqual(['items', 'nextCursor']);
    expect(schemas.ResourceIdPageDto.properties.nextCursor.nullable).toBe(true);
    expect(schemas.ResourceIdDto.required).toEqual(['id', 'contentChangedAt']);
    expect(schemas.ResourceIdDto.properties.contentChangedAt.nullable).toBe(
      true,
    );
  });
});
