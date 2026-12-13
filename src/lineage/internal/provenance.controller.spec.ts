import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import {
  LINEAGE_EVENTS,
  LINEAGE_WAREHOUSE,
  LineageUnavailableError,
  SEARCH_IDS,
} from './lineage.ports';
import { ProvenanceController } from './provenance.controller';
import { ProvenanceService } from './provenance.service';
import { useInternalLineageBodyLimit } from './lineage-body';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { LineageCache } from './lineage-cache';
import { LaneLimits, LineageLanes } from './lineage-lanes';
import { MemoryCache } from './testing/memory-cache';
import {
  fixtureCases,
  fixtureSources,
  loadFixture,
} from './testing/fixture-sources';

const KEY = 'internal-key-for-tests';
const DUPAGE = 'e5c1130a-7266-4a41-8875-f00fa8edeb74';

async function appWith(
  principal?: { externalId: string; keyId: string },
  unavailable = false,
) {
  return appWithSources(fixtureSources(loadFixture()), principal, unavailable);
}

const LIMITS: LaneLimits = {
  requests: { interactive: 4, bulk: 1 },
  slots: 4,
  queue: { interactive: 50, bulk: 100 },
  maxWaitMs: 20_000,
  retryAfterSeconds: 10,
};

async function appWithSources(
  sources: ReturnType<typeof fixtureSources>,
  principal?: { externalId: string; keyId: string },
  unavailable = false,
  lanes: LineageLanes = new LineageLanes(LIMITS),
) {
  if (unavailable) {
    sources.warehouse.stagingRow = async () => {
      throw new LineageUnavailableError(
        'a lineage table is not visible to the lineage role',
      );
    };
  }
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        load: [
          () => ({
            internalApiKey: KEY,
          }),
        ],
      }),
    ],
    controllers: [ProvenanceController],
    providers: [
      ProvenanceService,
      LineageCache,
      { provide: CACHE_MANAGER, useValue: new MemoryCache() },
      { provide: LineageLanes, useValue: lanes },
      { provide: LINEAGE_EVENTS, useValue: sources.events },
      { provide: SEARCH_IDS, useValue: sources.search },
      { provide: LINEAGE_WAREHOUSE, useValue: sources.warehouse },
    ],
  }).compile();
  const app: INestApplication = moduleRef.createNestApplication();
  useInternalLineageBodyLimit(app);
  if (principal) {
    app.use((req: any, _res: unknown, next: () => void) => {
      req.gatewayPrincipal = principal;
      next();
    });
  }
  app.useGlobalPipes(new ValidationPipe({ transform: true }));
  await app.init();
  return app;
}

const eligibleCase = () =>
  fixtureCases().find((c) => c.id === 'dupage-location-name-eligible')!;
const cell = (overrides: Record<string, unknown> = {}) => ({
  key: 'k1',
  ...eligibleCase().request,
  ...overrides,
});

describe('GET /internal/lineage/writers/:id/fields', () => {
  let app: INestApplication;
  afterEach(async () => app?.close());
  const WHATCOM = 'b49bfa54-feb4-461d-8db5-de5740fc1c71';

  async function appWithParityEvent() {
    const { readFileSync } = await import('fs');
    const { join } = await import('path');
    const parity = JSON.parse(
      readFileSync(
        join(__dirname, 'testing', 'field-lineage-parity.json'),
        'utf8',
      ),
    );
    const fixture = loadFixture();
    fixture.events.push(parity.event);
    return appWithSources(fixtureSources(fixture));
  }

  it('answers each column with its verdict, the bindings and the epoch as ETag', async () => {
    app = await appWithParityEvent();
    const res = await request(app.getHttpServer())
      .get(`/internal/lineage/writers/${WHATCOM}/fields?sourcePrefix=AIRTABLE_`)
      .set('x-internal-api-key', KEY)
      .expect(200);
    expect(res.body.schema).toBe('WHATCOMCOU_V2');
    expect(res.headers.etag).toBe(`"${res.body.epoch}"`);
    const appProcess = res.body.columns.find(
      (c: any) =>
        c.table === 'service_translations' &&
        c.column === 'application_process',
    );
    expect(appProcess).toMatchObject({ verdict: 'copy' });
    expect(res.body.bindings.length).toBeGreaterThan(0);
  });

  it('is 304 when the epoch has not moved', async () => {
    app = await appWithParityEvent();
    const first = await request(app.getHttpServer())
      .get(`/internal/lineage/writers/${WHATCOM}/fields`)
      .set('x-internal-api-key', KEY)
      .expect(200);
    await request(app.getHttpServer())
      .get(`/internal/lineage/writers/${WHATCOM}/fields`)
      .set('x-internal-api-key', KEY)
      .set('if-none-match', first.headers.etag)
      .expect(304);
  });

  it('is a 400 for an unknown writer or a malformed prefix, and a 401 without the key', async () => {
    app = await appWithParityEvent();
    await request(app.getHttpServer())
      .get(
        '/internal/lineage/writers/00000000-0000-0000-0000-000000000000/fields',
      )
      .set('x-internal-api-key', KEY)
      .expect(400);
    await request(app.getHttpServer())
      .get(`/internal/lineage/writers/${WHATCOM}/fields?sourcePrefix=x;drop`)
      .set('x-internal-api-key', KEY)
      .expect(400);
    await request(app.getHttpServer())
      .get(`/internal/lineage/writers/${WHATCOM}/fields`)
      .expect(401);
  });
});

describe('POST /internal/lineage/provenance', () => {
  let app: INestApplication;
  afterEach(async () => app?.close());

  it('needs the internal key', async () => {
    app = await appWith();
    await request(app.getHttpServer())
      .post('/internal/lineage/provenance')
      .send({ cells: [cell()] })
      .expect(401);
  });

  it('answers each cell in order with its key', async () => {
    app = await appWith();
    const res = await request(app.getHttpServer())
      .post('/internal/lineage/provenance')
      .set('x-internal-api-key', KEY)
      .send({
        cells: [
          cell({ key: 'a' }),
          cell({ key: 'b', shownValue: 'something else' }),
        ],
      })
      .expect(200);
    expect(res.body.results.map((r: any) => r.key)).toEqual(['a', 'b']);
    expect(res.body.results[0].eligibility).toEqual({
      eligible: true,
      target: eligibleCase().expected['target'],
    });
    expect(res.body.results[0].explanation.matchedColumn).toBe('NAME');
    expect(res.body.results[1].eligibility.refusal).toMatchObject({
      reason: 'value_superseded',
      settles: false,
    });
  });

  it('is a 400 for an unknown Resource Writer, for the whole request', async () => {
    app = await appWith();
    const res = await request(app.getHttpServer())
      .post('/internal/lineage/provenance')
      .set('x-internal-api-key', KEY)
      .send({
        cells: [
          cell(),
          cell({
            key: 'x',
            resourceWriterId: '00000000-0000-0000-0000-000000000000',
          }),
        ],
      })
      .expect(400);
    expect(res.body.message).toMatch(/Unknown Resource Writer/);
  });

  it.each([
    ['no cells', { cells: [] }],
    [
      'over 50 cells',
      {
        cells: Array.from({ length: 51 }, (_, i) => cell({ key: String(i) })),
      },
    ],
    [
      'an unknown id space',
      { cells: [cell({ record: { space: 'mongo', id: 'x' } })] },
    ],
    ['a lower-case field', { cells: [cell({ field: 'name' })] }],
    ['a missing shownValue', { cells: [{ ...cell(), shownValue: undefined }] }],
    ['a field with SQL in it', { cells: [cell({ field: 'NAME; DROP' })] }],
  ])('is a 400 for %s', async (_label, body) => {
    app = await appWith();
    await request(app.getHttpServer())
      .post('/internal/lineage/provenance')
      .set('x-internal-api-key', KEY)
      .send(body)
      .expect(400);
  });

  it('accepts a null shownValue (the person saw it empty)', async () => {
    app = await appWith();
    const res = await request(app.getHttpServer())
      .post('/internal/lineage/provenance')
      .set('x-internal-api-key', KEY)
      .send({ cells: [cell({ shownValue: null })] })
      .expect(200);
    expect(res.body.results[0].eligibility.refusal.reason).toBe(
      'value_superseded',
    );
  });

  it('is a 503 for the whole request when a source cannot be read, never a refusal', async () => {
    app = await appWith(undefined, true);
    const res = await request(app.getHttpServer())
      .post('/internal/lineage/provenance')
      .set('x-internal-api-key', KEY)
      .send({ cells: [cell()] })
      .expect(503);
    expect(res.body.message).toMatch(/Lineage unavailable/);
  });

  it('admits a gateway caller with the internal key, and refuses one without it', async () => {
    app = await appWith({ externalId: 'any-gateway-caller', keyId: 'k' });
    await request(app.getHttpServer())
      .post('/internal/lineage/provenance')
      .set('x-internal-api-key', KEY)
      .send({ cells: [cell()] })
      .expect(200);
    await request(app.getHttpServer())
      .post('/internal/lineage/provenance')
      .send({ cells: [cell()] })
      .expect(401);
  });

  it('answers a search-space cell through id translation', async () => {
    app = await appWith();
    const c = fixtureCases().find(
      (x) => x.id === 'dupage-organization-search-id-not-translated',
    )!;
    const res = await request(app.getHttpServer())
      .post('/internal/lineage/provenance')
      .set('x-internal-api-key', KEY)
      .send({ cells: [{ key: 's', ...c.request, resourceWriterId: DUPAGE }] })
      .expect(200);
    expect(res.body.results[0].eligibility.refusal.reason).toBe(
      'id_not_translated',
    );
  });

  it('answers a repeated cell from the cache, without reading Snowflake again', async () => {
    const sources = fixtureSources(loadFixture());
    const stagingRow = jest.spyOn(sources.warehouse, 'stagingRow');
    const latestRun = jest.spyOn(sources.warehouse, 'latestRun');
    app = await appWithSources(sources);
    const ask = (key: string) =>
      request(app.getHttpServer())
        .post('/internal/lineage/provenance')
        .set('x-internal-api-key', KEY)
        .send({ cells: [cell({ key })] })
        .expect(200);
    const first = await ask('a');
    const calls = stagingRow.mock.calls.length;
    const second = await ask('b');
    expect(calls).toBeGreaterThan(0);
    expect(stagingRow.mock.calls.length).toBe(calls);
    expect(latestRun).toHaveBeenCalledTimes(1);
    expect(second.body.results[0]).toEqual({
      ...first.body.results[0],
      key: 'b',
    });
  });

  it('takes the lane from x-lineage-lane, bulk by default, and refuses an unknown lane', async () => {
    const lanes = new LineageLanes(LIMITS);
    const run = jest.spyOn(lanes, 'run');
    app = await appWithSources(
      fixtureSources(loadFixture()),
      undefined,
      false,
      lanes,
    );
    const post = () =>
      request(app.getHttpServer())
        .post('/internal/lineage/provenance')
        .set('x-internal-api-key', KEY);
    await post()
      .send({ cells: [cell()] })
      .expect(200);
    expect(new Set(run.mock.calls.map((c) => c[0]))).toEqual(new Set(['bulk']));
    run.mockClear();
    await post()
      .set('x-lineage-lane', 'interactive')
      .send({ cells: [cell({ shownValue: 'not cached yet' })] })
      .expect(200);
    expect(new Set(run.mock.calls.map((c) => c[0]))).toEqual(
      new Set(['interactive']),
    );
    await post()
      .set('x-lineage-lane', 'urgent')
      .send({ cells: [cell()] })
      .expect(400);
  });

  it('answers 50 cells, the most a request may hold', async () => {
    app = await appWith();
    const res = await request(app.getHttpServer())
      .post('/internal/lineage/provenance')
      .set('x-internal-api-key', KEY)
      .send({
        cells: Array.from({ length: 50 }, (_, i) => cell({ key: String(i) })),
      })
      .expect(200);
    expect(res.body.results).toHaveLength(50);
  });

  it('is a 429 for a second bulk request while one runs, and still answers interactive', async () => {
    const sources = fixtureSources(loadFixture());
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const stagingRow = sources.warehouse.stagingRow.bind(sources.warehouse);
    let holdNext = true;
    sources.warehouse.stagingRow = async (...args) => {
      if (holdNext) {
        holdNext = false;
        await gate;
      }
      return stagingRow(...args);
    };
    app = await appWithSources(sources);
    const post = () =>
      request(app.getHttpServer())
        .post('/internal/lineage/provenance')
        .set('x-internal-api-key', KEY);
    const running = post()
      .send({ cells: [cell()] })
      .then((r) => r);
    while (holdNext) await new Promise((r) => setTimeout(r, 5));
    const second = await post()
      .send({ cells: [cell({ shownValue: 'other' })] })
      .expect(429);
    expect(second.headers['retry-after']).toBe('10');
    await post()
      .set('x-lineage-lane', 'interactive')
      .send({ cells: [cell({ shownValue: 'interactive' })] })
      .expect(200);
    release();
    expect((await running).status).toBe(200);
    await post()
      .send({ cells: [cell({ shownValue: 'after' })] })
      .expect(200);
  });

  it('is a 429 with Retry-After when the lane is full, never a refusal', async () => {
    const lanes = new LineageLanes({
      ...LIMITS,
      slots: 1,
      queue: { interactive: 0, bulk: 0 },
    });
    let release!: () => void;
    const held = lanes.run(
      'bulk',
      () => new Promise<void>((r) => (release = r)),
    );
    app = await appWithSources(
      fixtureSources(loadFixture()),
      undefined,
      false,
      lanes,
    );
    const res = await request(app.getHttpServer())
      .post('/internal/lineage/provenance')
      .set('x-internal-api-key', KEY)
      .send({ cells: [cell()] })
      .expect(429);
    expect(res.headers['retry-after']).toBe('10');
    expect(res.body.message).toMatch(/Lineage unavailable/);
    await request(app.getHttpServer())
      .get('/internal/lineage/writers/' + DUPAGE + '/fields')
      .set('x-internal-api-key', KEY)
      .expect(429);
    release();
    await held;
  });
});
