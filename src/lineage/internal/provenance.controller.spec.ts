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
import { LineageCallerGuard } from './lineage-caller.guard';
import { ProvenanceController } from './provenance.controller';
import { ProvenanceService } from './provenance.service';
import { useInternalLineageBodyLimit } from './lineage-body';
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
  const sources = fixtureSources(loadFixture());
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
            lineage: { allowedCallers: ['dagster'] },
          }),
        ],
      }),
    ],
    controllers: [ProvenanceController],
    providers: [
      ProvenanceService,
      LineageCallerGuard,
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
      'over 1,000 cells',
      {
        cells: Array.from({ length: 1001 }, (_, i) => cell({ key: String(i) })),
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

  it('refuses a gateway caller that is not on the allowlist, and admits one that is', async () => {
    app = await appWith({ externalId: 'some-partner', keyId: 'k' });
    await request(app.getHttpServer())
      .post('/internal/lineage/provenance')
      .set('x-internal-api-key', KEY)
      .send({ cells: [cell()] })
      .expect(403);
    await app.close();
    app = await appWith({ externalId: 'dagster', keyId: 'k' });
    await request(app.getHttpServer())
      .post('/internal/lineage/provenance')
      .set('x-internal-api-key', KEY)
      .send({ cells: [cell()] })
      .expect(200);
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
});
