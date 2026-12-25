import {
  Controller,
  Get,
  INestApplication,
  Post,
  ServiceUnavailableException,
  MiddlewareConsumer,
  Module,
  NestModule,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { CustomHeaders } from '../../common/decorators/CustomHeaders';
import {
  API_VERSION_MIDDLEWARE_ROUTES,
  ApiVersionMiddleware,
} from '../../common/middleware/ApiVersionMiddleware';
import { LocaleMiddleware } from '../../common/middleware/LocaleMiddleware';
import { HttpExceptionFilter } from '../../common/filters/global-exception.filter';
import { GlobalValidationPipe } from '../../common/pipes/global-validation.pipe';
import { V2SearchQueryDto } from './dto/v2-search-query.dto';
import { configureHttp } from '../../common/http/configure-http';
import { unknownRegionsError } from '../../region/internal/region.constants';
import { resolveArea } from '../../search/internal/area/resolve-area';
import { SearchUtilsService } from '../../search/search-utils.service';
import { apiErrorsOf } from '../../common/errors/api-error';
import { V2HeadersPipe } from './v2-headers.pipe';
import { V2RepeatedParamsGuard } from './v2-repeated-params.guard';
import { V2SearchQueryPipe } from './v2-search-query.pipe';
import { V2UrlMirrorsGuard } from './v2-url-mirrors.guard';
import { PAGE_NOT_READ_TEXT } from './v2-search.service';

@Controller('v2/search')
class ProbeController {
  @Get()
  @UseGuards(V2UrlMirrorsGuard, V2RepeatedParamsGuard)
  get(
    @Query(new V2SearchQueryPipe()) query: V2SearchQueryDto,
    @CustomHeaders(new V2HeadersPipe()) headers: Record<string, string>,
  ) {
    return { ok: query.limit, locale: headers['accept-language'] };
  }

  @Get('unread')
  unread() {
    throw new ServiceUnavailableException(PAGE_NOT_READ_TEXT);
  }

  @Post()
  post() {
    return { ok: true };
  }
}

@Module({ controllers: [ProbeController] })
class ProbeModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(ApiVersionMiddleware)
      .forRoutes(API_VERSION_MIDDLEWARE_ROUTES);
    consumer.apply(LocaleMiddleware).forRoutes(ProbeController);
  }
}

const TENANT = '7c5a0e1e-0000-4000-8000-000000000000';
const BASE = `tenant_id=${TENANT}&locale=en`;

describe('v2 error answer contract (api-sw-errors)', () => {
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ProbeModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureHttp(app);
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalPipes(new GlobalValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = `${await app.getUrl()}/v2/search`;
  });
  afterAll(() => app.close());

  const get = async (qs: string, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}?${qs}`, {
      headers: { 'x-tenant-id': TENANT, ...headers },
    });
    return { status: res.status, body: await res.json() };
  };

  it.each([
    ['unknown parameter', `${BASE}&bogus=1`, 'bogus', 'unknown_parameter'],
    ['invalid value', `${BASE}&limit=abc`, 'limit', 'invalid_value'],
    ['repeated parameter', `${BASE}&limit=1&limit=5`, 'limit', 'repeated'],
    [
      'missing locale',
      'tenant_id=7c5a0e1e-0000-4000-8000-000000000000',
      'locale',
      'missing',
    ],
    ['bad tenant_id', 'tenant_id=abc&locale=en', 'tenant_id', 'invalid_value'],
    [
      'empty organization_name',
      `${BASE}&organization_name=`,
      'organization_name',
      'invalid_value',
    ],
    [
      'blank organization_name',
      `${BASE}&organization_name=%20%20`,
      'organization_name',
      'invalid_value',
    ],
    [
      'too long organization_name',
      `${BASE}&organization_name=${'x'.repeat(201)}`,
      'organization_name',
      'too_long',
    ],
  ])(
    '%s: 400 with the old fields and errors[]',
    async (_n, qs, parameter, code) => {
      const { status, body } = await get(qs);
      expect(status).toBe(400);
      expect(Object.keys(body).sort()).toEqual(
        ['errors', 'message', 'method', 'path', 'status'].sort(),
      );
      expect(body.status).toBe(400);
      expect(body.errors.length).toBeGreaterThan(0);
      for (const item of body.errors) {
        expect(Object.keys(item).sort()).toEqual([
          'code',
          'message',
          'parameter',
        ]);
      }
      expect(body.errors[0]).toMatchObject({ parameter, code });
      const messages = [body.message].flat();
      expect(body.errors.map((e: { message: string }) => e.message)).toEqual(
        messages,
      );
    },
  );

  it.each([
    ['a region tag', `tenant_id=${TENANT}&locale=en-US`, {}, 'locale'],
    ['an unknown language', `tenant_id=${TENANT}&locale=xx`, {}, 'locale'],
    ['x-api-version 2', BASE, { 'x-api-version': '2' }, 'x-api-version'],
  ])('%s names its parameter', async (_n, qs, headers, parameter) => {
    const { status, body } = await get(qs, headers as Record<string, string>);
    expect(status).toBe(400);
    expect(body.errors).toEqual([
      { parameter, code: 'unsupported_value', message: body.message },
    ]);
  });

  it.each([
    ['malformed JSON', '{', 'application/json', 400, 'invalid_value'],
    ['a JSON array', '[1]', 'application/json', 400, 'invalid_value'],
    ['a bare JSON string', '"a"', 'application/json', 400, 'invalid_value'],
    [
      'a body over the limit',
      `{"a":"${'x'.repeat(200_000)}"}`,
      'application/json',
      413,
      'too_long',
    ],
    [
      'an unknown charset',
      '{}',
      'application/json; charset=zz',
      415,
      'unsupported_value',
    ],
  ])('%s names the body', async (_n, body, type, status, code) => {
    const res = await fetch(`${base}?${BASE}`, {
      method: 'POST',
      headers: { 'content-type': type, origin: 'https://example.org' },
      body,
    });
    const answer = await res.json();
    expect(res.status).toBe(status);
    expect(res.headers.get('x-request-id')).toBeTruthy();
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(answer.errors).toEqual([
      { parameter: 'body', code, message: answer.message },
    ]);
  });

  it.each([
    ['needs=N-HOU&not_needed=N-HOU', 'not_needed'],
    ['needs=N-HOU&unanswered=N-HOU', 'unanswered'],
    ['not_needed=N-HOU&unanswered=N-HOU', 'unanswered'],
  ])('%s names the second list', async (params, parameter) => {
    const { status, body } = await get(`${BASE}&${params}`);
    expect(status).toBe(400);
    expect(body.errors).toEqual([
      { parameter, code: 'invalid_value', message: body.message[0] },
    ]);
  });

  it('a distance over the region limit names distance', async () => {
    const error = await resolveArea(
      { region: ['state:WA'], distance: 101 },
      {} as never,
      {} as never,
      async () => ({}) as never,
    ).catch((e: unknown) => e);
    expect(apiErrorsOf(error)).toEqual([
      expect.objectContaining({ parameter: 'distance' }),
    ]);
  });

  it('an unknown region id names region', () => {
    expect(apiErrorsOf(unknownRegionsError(['county:99999']))).toEqual([
      expect.objectContaining({ parameter: 'region' }),
    ]);
  });

  it('a boundary search without geometry names geometry', () => {
    let thrown: unknown;
    try {
      SearchUtilsService.buildFilters(
        {},
        undefined,
        0,
        undefined,
        'boundary',
        undefined,
      );
    } catch (error) {
      thrown = error;
    }
    expect(apiErrorsOf(thrown)).toEqual([
      expect.objectContaining({ parameter: 'geometry' }),
    ]);
  });

  it('a page that could not be read is a 503 with service_unavailable', async () => {
    const res = await fetch(`${base}/unread`);
    const body = await res.json();
    expect(res.status).toBe(503);
    expect(body.errors[0]).toMatchObject({
      code: 'service_unavailable',
      message: PAGE_NOT_READ_TEXT,
    });
  });

  it('an unknown route is a 404 with parameter null', async () => {
    const res = await fetch(`${base}/nope`);
    const body = await res.json();
    expect(res.status).toBe(404);
    expect(body.errors[0]).toMatchObject({
      parameter: null,
      code: 'not_found',
    });
  });
});
