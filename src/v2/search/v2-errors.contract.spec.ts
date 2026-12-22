import {
  Controller,
  Get,
  INestApplication,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { HttpExceptionFilter } from '../../common/filters/global-exception.filter';
import { GlobalValidationPipe } from '../../common/pipes/global-validation.pipe';
import { V2SearchQueryDto } from './dto/v2-search-query.dto';
import { V2RepeatedParamsGuard } from './v2-repeated-params.guard';
import { V2SearchQueryPipe } from './v2-search-query.pipe';
import { V2UrlMirrorsGuard } from './v2-url-mirrors.guard';

@Controller('probe')
class ProbeController {
  @Get()
  @UseGuards(V2UrlMirrorsGuard, V2RepeatedParamsGuard)
  get(@Query(new V2SearchQueryPipe()) query: V2SearchQueryDto) {
    return { ok: query.limit };
  }
}

const BASE = 'tenant_id=7c5a0e1e-0000-4000-8000-000000000000&locale=en';

describe('v2 error answer contract (api-sw-errors)', () => {
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalPipes(new GlobalValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = `${await app.getUrl()}/probe`;
  });
  afterAll(() => app.close());

  const get = async (qs: string) => {
    const res = await fetch(`${base}?${qs}`);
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
