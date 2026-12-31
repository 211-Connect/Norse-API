import {
  Controller,
  Get,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { ApiTags, SwaggerModule } from '@nestjs/swagger';
import { ConfigModule } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { buildSwaggerConfig } from 'src/common/swagger/swagger-config';
import { encodePlaceCursor } from './place.query';
import { RegionInternalModule } from './region.module';
import { apiVersioningOptions } from 'src/common/versioning/api-version';
import Ajv from 'ajv';
import { createInternalRegionsOpenApi } from 'src/common/swagger/internal-regions-openapi';

const INTERNAL_API_KEY = 'internal-key-for-tests';

/** A published route, so an empty document cannot pass the exclusion check. */
@ApiTags('Control')
@Controller('published-control')
class PublishedControlController {
  @Get()
  ping() {
    return 'ok';
  }
}

describe('RegionController (internal/regions)', () => {
  let app: INestApplication;
  const search = jest.fn();
  const empty = { hits: { hits: [] } };
  const lastRequest = () => search.mock.calls[search.mock.calls.length - 1][0];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => ({ internalApiKey: INTERNAL_API_KEY })],
        }),
        RegionInternalModule,
      ],
      controllers: [PublishedControlController],
    })
      .overrideProvider(ElasticsearchService)
      .useValue({ search })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: false,
        forbidNonWhitelisted: false,
      }),
    );
    app.enableVersioning(apiVersioningOptions);
    const document = SwaggerModule.createDocument(app, buildSwaggerConfig());
    SwaggerModule.setup('swagger', app, document, {
      jsonDocumentUrl: 'swagger/json',
    });
    await app.init();
  });

  afterAll(() => app.close());

  beforeEach(() => {
    search.mockReset();
    search.mockResolvedValue(empty);
  });

  const get = (path: string) =>
    request(app.getHttpServer())
      .get(path)
      .set('x-api-version', '1')
      .set('x-internal-api-key', INTERNAL_API_KEY);

  it('serves the internal routes (so their absence from the document is meaningful)', async () => {
    await get('/internal/regions?q=jack').expect(200);
  });

  describe('published OpenAPI document', () => {
    it('lists published routes but not the internal region routes', async () => {
      const res = await request(app.getHttpServer())
        .get('/swagger/json')
        .expect(200);
      const paths = Object.keys(res.body.paths);
      expect(paths).toContain('/published-control');
      expect(paths.filter((p) => p.includes('regions'))).toEqual([]);
      expect(JSON.stringify(res.body)).not.toMatch(
        /RegionSummary|RegionSearch|RegionDetail|RegionAttribution|RegionIdParam/,
      );
    });
  });

  describe('GET /internal/regions', () => {
    it('parses types, states and limit from the query string', async () => {
      const res = await get(
        '/internal/regions?q=jack&types=state,county&states=mo,KS&limit=25',
      ).expect(200);
      expect(res.body).toEqual({ items: [] });
      const req = lastRequest();
      expect(req.size).toBe(25);
      expect(req.query.bool.filter).toEqual([
        { terms: { type: ['state', 'county'] } },
      ]);
      expect(req.query.bool.should).toContainEqual({
        constant_score: {
          filter: { terms: { state: ['MO', 'KS'] } },
          boost: 4,
        },
      });
    });

    it('accepts repeated types params', async () => {
      await get('/internal/regions?q=jack&types=state&types=zip').expect(200);
      expect(lastRequest().query.bool.filter).toEqual([
        { terms: { type: ['state', 'zip'] } },
      ]);
    });

    it.each([
      ['no q', ''],
      ['empty q', 'q='],
      ['blank q', 'q=%20%20'],
      ['limit over the cap', 'q=jack&limit=26'],
      ['limit zero', 'q=jack&limit=0'],
      ['limit not a number', 'q=jack&limit=ten'],
      ['unknown type', 'q=jack&types=city'],
      ['empty types', 'q=jack&types='],
      ['bad state code', 'q=jack&states=MOO'],
      ['q too long', `q=${'a'.repeat(101)}`],
    ])('rejects %s with 400', async (_label, qs) => {
      await get(`/internal/regions?${qs}`).expect(400);
      expect(search).not.toHaveBeenCalled();
    });
  });

  describe('Place Regions', () => {
    const place = {
      id: 'place:5367000',
      name: 'Spokane',
      state: 'WA',
      slug: 'spokane-wa',
      place_type: 'city',
      fips: '5367000',
      lsad: '25',
      centroid: [-117.4, 47.6],
      geometry: {
        type: 'MultiPolygon',
        coordinates: [
          [
            [
              [-117.6, 47.5],
              [-117.3, 47.5],
              [-117.3, 47.7],
              [-117.6, 47.5],
            ],
          ],
          [
            [
              [-117.2, 47.8],
              [-117.1, 47.8],
              [-117.1, 47.9],
              [-117.2, 47.8],
            ],
          ],
        ],
      },
    };

    it('matches real list and detail responses against the generated internal contract', async () => {
      const document = await createInternalRegionsOpenApi();
      const ajv = new Ajv({ strict: false });
      const list = ajv.compile({
        components: document.components,
        $ref: '#/components/schemas/PlaceListDto',
      });
      const detail = ajv.compile({
        components: document.components,
        $ref: '#/components/schemas/PlaceDetailDto',
      });

      search.mockResolvedValueOnce({ hits: { hits: [{ _source: place }] } });
      const listResponse = await get(
        '/internal/regions/places?state=WA',
      ).expect(200);
      expect(list(listResponse.body)).toBe(true);
      expect(list({ ...listResponse.body, next_cursor: 42 })).toBe(false);

      for (const geometry of [
        place.geometry,
        { type: 'Polygon', coordinates: place.geometry.coordinates[0] },
      ]) {
        search.mockResolvedValueOnce({
          hits: { hits: [{ _source: { ...place, geometry } }] },
        });
        const response = await get(
          '/internal/regions/places/spokane-wa',
        ).expect(200);
        expect(detail(response.body)).toBe(true);
        expect(
          detail({
            ...response.body,
            geometry: { type: 'Point', coordinates: [1, 2] },
          }),
        ).toBe(false);
      }
    });

    it('lists summaries, filters by state and pages after the last returned Place', async () => {
      search.mockResolvedValueOnce({
        hits: {
          hits: [
            { _source: place },
            {
              _source: {
                ...place,
                id: 'place:5367001',
                slug: 'spokane-wa-5367001',
              },
            },
          ],
        },
      });
      const first = await get(
        '/internal/regions/places?state=WA&limit=1',
      ).expect(200);
      expect(first.body.items).toEqual([
        {
          id: place.id,
          name: place.name,
          state: 'WA',
          slug: place.slug,
          place_type: 'city',
        },
      ]);
      expect(first.body.next_cursor).toEqual(expect.any(String));
      expect(lastRequest().query.bool.filter).toEqual([
        { term: { type: 'place' } },
        { term: { state: 'WA' } },
      ]);
      const next = await get(
        `/internal/regions/places?state=WA&limit=1&cursor=${first.body.next_cursor}`,
      ).expect(200);
      expect(next.body).toEqual({ items: [], next_cursor: null });
      expect(lastRequest().search_after).toEqual([
        'spokane-wa',
        'place:5367000',
      ]);
      await get(
        `/internal/regions/places?state=OR&cursor=${first.body.next_cursor}`,
      ).expect(400);
    });

    it('resolves a slug exactly and derives a bbox from all geometry parts', async () => {
      search.mockResolvedValueOnce({ hits: { hits: [{ _source: place }] } });
      const response = await get('/internal/regions/places/spokane-wa').expect(
        200,
      );
      expect(response.body).toEqual({
        id: place.id,
        type: 'place',
        name: 'Spokane',
        state: 'WA',
        slug: 'spokane-wa',
        place_type: 'city',
        fips: '5367000',
        lsad: '25',
        centroid: { lng: -117.4, lat: 47.6 },
        bbox: [-117.6, 47.5, -117.1, 47.9],
        geometry: place.geometry,
      });
      expect(lastRequest().query.bool.filter).toEqual([
        { term: { type: 'place' } },
        { term: { slug: 'spokane-wa' } },
      ]);
      await get('/internal/regions/places/missing-wa').expect(404);
      await get('/internal/regions/places/Bad_slug').expect(400);
    });

    describe('GNIS community', () => {
      const community = {
        id: 'place:gnis:01504949',
        name: 'Ford',
        state: 'WA',
        slug: 'ford-wa',
        place_type: 'community',
        centroid: [-117.83, 47.89],
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [-117.9, 47.8],
              [-117.7, 47.8],
              [-117.7, 48],
              [-117.9, 47.8],
            ],
          ],
        },
      };

      it('returns a detail without fips or lsad that matches the contract', async () => {
        search.mockResolvedValueOnce({
          hits: { hits: [{ _source: community }] },
        });
        const response = await get('/internal/regions/places/ford-wa').expect(
          200,
        );
        expect(response.body).toEqual({
          id: 'place:gnis:01504949',
          type: 'place',
          name: 'Ford',
          state: 'WA',
          slug: 'ford-wa',
          place_type: 'community',
          centroid: { lng: -117.83, lat: 47.89 },
          bbox: [-117.9, 47.8, -117.7, 48],
          geometry: community.geometry,
        });

        const document = await createInternalRegionsOpenApi();
        const detail = new Ajv({ strict: false }).compile({
          components: document.components,
          $ref: '#/components/schemas/PlaceDetailDto',
        });
        expect(detail(response.body)).toBe(true);
      });

      it('pages past a page that ends on one', async () => {
        search.mockResolvedValueOnce({
          hits: { hits: [{ _source: community }, { _source: place }] },
        });
        const first = await get(
          '/internal/regions/places?state=WA&limit=1',
        ).expect(200);
        expect(first.body.items[0].id).toBe(community.id);

        await get(
          `/internal/regions/places?state=WA&limit=1&cursor=${first.body.next_cursor}`,
        ).expect(200);
        expect(lastRequest().sort).toEqual([{ slug: 'asc' }, { id: 'asc' }]);
        expect(lastRequest().search_after).toEqual([
          'ford-wa',
          'place:gnis:01504949',
        ]);
      });

      it.each(['place:gnis:1504949', 'place:gnis:', 'place:abc'])(
        'rejects a cursor with the malformed id %s',
        async (id) => {
          const cursor = encodePlaceCursor('WA', 'ford-wa', id);
          await get(
            `/internal/regions/places?state=WA&cursor=${cursor}`,
          ).expect(400);
          expect(search).not.toHaveBeenCalled();
        },
      );
    });

    it('requires the internal key and excludes Places from existing typeahead', async () => {
      await request(app.getHttpServer())
        .get('/internal/regions/places')
        .set('x-api-version', '1')
        .expect(401);
      await get('/internal/regions?q=spokane').expect(200);
      expect(lastRequest().query.bool.filter).toEqual([
        { terms: { type: ['state', 'county', 'zip'] } },
      ]);
    });
  });

  describe('GET /internal/regions/:id', () => {
    it.each([
      'state:MO',
      'county:29095',
      'zip:64130',
      'county%3A29095',
      'place:gnis:01522828',
    ])(
      'accepts well-formed id %s and 404s when ES has no such Region',
      async (id) => {
        await get(`/internal/regions/${id}`).expect(404);
        expect(search).toHaveBeenCalledTimes(1);
      },
    );

    it('returns the Region with geometry', async () => {
      search.mockResolvedValue({
        hits: {
          hits: [
            {
              _source: {
                id: 'state:MO',
                type: 'state',
                name: 'Missouri',
                state: 'MO',
                fips: null,
                zip: null,
                geometry: { type: 'MultiPolygon', coordinates: [] },
              },
            },
          ],
        },
      });
      const res = await get('/internal/regions/state:MO').expect(200);
      expect(res.body).toEqual({
        id: 'state:MO',
        type: 'state',
        name: 'Missouri',
        state: 'MO',
        geometry: { type: 'MultiPolygon', coordinates: [] },
      });
    });

    it('with distance also returns the outline grown by that many miles', async () => {
      const square = {
        type: 'Polygon',
        coordinates: [
          [
            [-94.5, 39],
            [-94.4, 39],
            [-94.4, 39.1],
            [-94.5, 39.1],
            [-94.5, 39],
          ],
        ],
      };
      search.mockResolvedValue({
        hits: {
          hits: [
            {
              _source: {
                id: 'zip:64130',
                type: 'zip',
                name: '64130',
                state: 'MO',
                geometry: square,
              },
            },
          ],
        },
      });
      const res = await get('/internal/regions/zip:64130?distance=10').expect(
        200,
      );
      expect(res.body.geometry).toEqual(square);
      expect(res.body.distance).toBe(10);
      expect(res.body.reach_geometry.type).toBe('Polygon');
    });

    it.each(['101', '-1', '2.5', 'ten'])(
      'rejects distance %s with 400',
      async (distance) => {
        search.mockClear();
        await get(`/internal/regions/zip:64130?distance=${distance}`).expect(
          400,
        );
        expect(search).not.toHaveBeenCalled();
      },
    );

    it.each([
      'state:mo',
      'state:MOO',
      'county:2909',
      'county:290955',
      'county:MO',
      'zip:6413',
      'zip:64130-1234',
      'city:kansas',
      'MO',
    ])('rejects malformed id %s with 400 without calling ES', async (id) => {
      await get(`/internal/regions/${id}`).expect(400);
      expect(search).not.toHaveBeenCalled();
    });
  });

  describe('POST /internal/regions/pin-check', () => {
    const post = (body: object, key: string | null = INTERNAL_API_KEY) => {
      const req = request(app.getHttpServer())
        .post('/internal/regions/pin-check')
        .set('x-api-version', '1');
      return (key ? req.set('x-internal-api-key', key) : req).send(body);
    };
    const pin = {
      key: 'loc-1',
      lat: 40.3641,
      lng: -111.7385,
      city: 'Manila',
      state: 'ut',
      zip: '84046',
    };
    const body = { town_within_m: 10000, zip_within_m: 1000, pins: [pin] };

    it('finds the named towns, then answers every pin in one search', async () => {
      search
        .mockResolvedValueOnce({
          hits: {
            hits: [
              {
                _source: {
                  id: 'place:4947620',
                  name: 'Manila',
                  state: 'UT',
                  aliases: ['Manila town'],
                },
              },
            ],
          },
        })
        .mockResolvedValueOnce({
          hits: {
            hits: [{ _source: { id: 'zip:84046' }, matched_queries: ['zk0'] }],
          },
        });

      const res = await post(body).expect(200);
      expect(res.body).toEqual({
        results: [
          {
            key: 'loc-1',
            town: { ids: ['place:4947620'], within: false },
            zip: { id: 'zip:84046', found: true, within: false },
          },
        ],
      });
      expect(search).toHaveBeenCalledTimes(2);
      const [townReq, nearReq] = search.mock.calls.map((call) => call[0]);
      expect(townReq.query.bool.filter).toContainEqual({
        terms: { state: ['UT'] },
      });
      expect(JSON.stringify(nearReq.query)).toContain('"distance":"10000m"');
      expect(JSON.stringify(nearReq.query)).toContain('"distance":"1000m"');
    });

    it('matches its response against the generated internal contract', async () => {
      const document = await createInternalRegionsOpenApi();
      expect(document.paths['/internal/regions/pin-check']?.post).toBeDefined();
      const ajv = new Ajv({ strict: false });
      const valid = ajv.compile({
        components: document.components,
        $ref: '#/components/schemas/PinCheckResponseDto',
      });
      search
        .mockResolvedValueOnce({ hits: { hits: [] } })
        .mockResolvedValueOnce({
          hits: {
            hits: [
              { _source: { id: 'zip:84046' }, matched_queries: ['zk0', 'z0'] },
            ],
          },
        });
      const res = await post(body).expect(200);
      expect(valid(res.body)).toBe(true);
      expect(
        valid({ results: [{ ...res.body.results[0], zip: { found: 'yes' } }] }),
      ).toBe(false);
    });

    it('does not call Elasticsearch when no pin has a town or a ZIP', async () => {
      const res = await post({
        ...body,
        pins: [{ key: 'k', lat: 1, lng: 2, state: 'WA' }],
      }).expect(200);
      expect(res.body.results).toEqual([
        {
          key: 'k',
          town: { ids: [], within: null },
          zip: { id: null, found: false, within: null },
        },
      ]);
      expect(search).not.toHaveBeenCalled();
    });

    it('requires the internal key', async () => {
      await post(body, null).expect(401);
      await post(body, 'wrong').expect(401);
      expect(search).not.toHaveBeenCalled();
    });

    it.each([
      ['no pins', { ...body, pins: [] }],
      [
        'too many pins',
        {
          ...body,
          pins: Array.from({ length: 201 }, (_, i) => ({
            ...pin,
            key: String(i),
          })),
        },
      ],
      ['latitude out of range', { ...body, pins: [{ ...pin, lat: 91 }] }],
      ['longitude not a number', { ...body, pins: [{ ...pin, lng: 'west' }] }],
      ['bad state', { ...body, pins: [{ ...pin, state: 'Utah' }] }],
      ['ZIP+4', { ...body, pins: [{ ...pin, zip: '84046-1234' }] }],
      ['no key', { ...body, pins: [{ ...pin, key: undefined }] }],
      ['no town distance', { zip_within_m: 1000, pins: [pin] }],
      ['negative ZIP distance', { ...body, zip_within_m: -1 }],
      ['town distance over the cap', { ...body, town_within_m: 100001 }],
    ])('rejects %s with 400', async (_label, bad) => {
      await post(bad).expect(400);
      expect(search).not.toHaveBeenCalled();
    });
  });
});
