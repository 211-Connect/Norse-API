import { Controller, Get, INestApplication, Module, Req } from '@nestjs/common';
import { Logger as NestLogger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { isUUID } from 'class-validator';
import type { Request } from 'express';
import { Logger, LoggerModule } from 'nestjs-pino';
import pino from 'pino';
import request from 'supertest';
import { configureHttp } from '../http/configure-http';
import { buildLoggerOptions } from '../logger/logger-config';
import {
  REQUEST_ID_HEADER,
  SEARCH_ID_HEADER,
  setSearchIdHeader,
} from './request-id';

@Controller('probe')
class ProbeController {
  private readonly logger = new NestLogger(ProbeController.name);

  @Get()
  get() {
    return { ok: true };
  }

  @Get('search')
  search(@Req() req: Request) {
    setSearchIdHeader(req);
    this.logger.warn('searched');
    return { ok: true };
  }
}

describe('request ID (ISS-2915)', () => {
  let app: INestApplication;
  const lines: Record<string, any>[] = [];

  beforeAll(async () => {
    const options = buildLoggerOptions('log').pinoHttp as pino.LoggerOptions;
    delete (options as { transport?: unknown }).transport;
    const stream = {
      write: (chunk: string) => lines.push(JSON.parse(chunk)),
    };

    @Module({
      imports: [LoggerModule.forRoot({ pinoHttp: [options, stream] })],
      controllers: [ProbeController],
    })
    class TestModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [TestModule],
    }).compile();
    app = moduleRef.createNestApplication({ bufferLogs: true });
    app.useLogger(app.get(Logger));
    configureHttp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    lines.length = 0;
  });

  const http = () => request(app.getHttpServer());

  it('sets a new UUIDv7 x-request-id on every response', async () => {
    const first = await http().get('/probe').expect(200);
    const second = await http().get('/probe').expect(200);
    expect(isUUID(first.headers[REQUEST_ID_HEADER], '7')).toBe(true);
    expect(isUUID(second.headers[REQUEST_ID_HEADER], '7')).toBe(true);
    expect(second.headers[REQUEST_ID_HEADER]).not.toBe(
      first.headers[REQUEST_ID_HEADER],
    );
  });

  it('does not reuse a client-sent x-request-id', async () => {
    const res = await http()
      .get('/probe')
      .set(REQUEST_ID_HEADER, 'client-chosen')
      .expect(200);
    expect(isUUID(res.headers[REQUEST_ID_HEADER], '7')).toBe(true);
  });

  it('puts the ID on a 404 for an unknown route', async () => {
    const res = await http().get('/nowhere').expect(404);
    expect(isUUID(res.headers[REQUEST_ID_HEADER], '7')).toBe(true);
  });

  it('sets x-search-id equal to x-request-id and logs it as req.id', async () => {
    const res = await http().get('/probe/search').expect(200);
    const id = res.headers[REQUEST_ID_HEADER];
    expect(res.headers[SEARCH_ID_HEADER]).toBe(id);
    expect(lines.find((l) => l.msg === 'searched')?.req.id).toBe(id);
  });

  it('exposes both headers to browsers (CORS)', async () => {
    const res = await http().get('/probe').set('Origin', 'https://example.org');
    const exposed = String(res.headers['access-control-expose-headers']);
    expect(exposed).toContain(REQUEST_ID_HEADER);
    expect(exposed).toContain(SEARCH_ID_HEADER);
  });
});
