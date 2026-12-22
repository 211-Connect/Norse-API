import {
  Controller,
  Get,
  INestApplication,
  Query,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { V2SearchQueryDto } from './dto/v2-search-query.dto';
import { V2RepeatedParamsGuard } from './v2-repeated-params.guard';
import { V2SearchQueryPipe } from './v2-search-query.pipe';

@Controller('probe')
class ProbeController {
  @Get()
  @UseGuards(V2RepeatedParamsGuard)
  get(@Query(new V2SearchQueryPipe()) query: V2SearchQueryDto) {
    return {
      coords: query.coords,
      needs: query.needs,
      not_needed: query.not_needed,
      unanswered: query.unanswered,
    };
  }
}

const BASE = 'tenant_id=7c5a0e1e-0000-4000-8000-000000000000&locale=en';

describe('V2RepeatedParamsGuard behind the global ValidationPipe of main.ts', () => {
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: false,
        forbidNonWhitelisted: false,
      }),
    );
    await app.listen(0, '127.0.0.1');
    base = `${await app.getUrl()}/probe`;
  });

  afterAll(async () => {
    await app.close();
  });

  it('accepts one coords value', async () => {
    const res = await fetch(`${base}?${BASE}&coords=-120.74,47.75`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ coords: [-120.74, 47.75] });
  });

  it('accepts one coords value with one region', async () => {
    const res = await fetch(
      `${base}?${BASE}&coords=-120.74,47.75&region=state:WA`,
    );
    expect(res.status).toBe(200);
  });

  it('rejects coords sent twice', async () => {
    const res = await fetch(`${base}?${BASE}&coords=-120,47&coords=-121,48`);
    expect(res.status).toBe(400);
    expect((await res.json()).message).toContain(
      'coords was sent 2 times; send it once',
    );
  });

  it('rejects a repeated single-value param', async () => {
    const res = await fetch(`${base}?${BASE}&limit=1&limit=5`);
    expect(res.status).toBe(400);
    expect((await res.json()).message).toContain(
      'limit was sent 2 times; send it once',
    );
  });

  it('names the repeated parameter in errors[] and keeps message', async () => {
    const res = await fetch(`${base}?${BASE}&limit=1&limit=5`);
    const body = await res.json();
    expect(body.errors).toEqual([
      {
        parameter: 'limit',
        code: 'repeated',
        message: 'limit was sent 2 times; send it once',
      },
    ]);
    expect(body.message).toEqual(['limit was sent 2 times; send it once']);
  });

  it('lets list params repeat', async () => {
    const res = await fetch(`${base}?${BASE}&region=state:WA&region=state:VA`);
    expect(res.status).toBe(200);
  });

  it.each([
    ['needs', 'needs'],
    ['not_needed', 'not_needed'],
    ['unanswered', 'unanswered'],
    ['passed_needs', 'not_needed'],
  ])('lets %s repeat and keeps every value', async (name, readAs) => {
    const res = await fetch(
      `${base}?${BASE}&${name}=N-FOD-01&${name}=N-FOD-02`,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ [readAs]: ['N-FOD-01', 'N-FOD-02'] });
  });
});
