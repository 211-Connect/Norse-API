jest.mock('@arcjet/nest', () => ({ ARCJET: 'ARCJET' }));
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { HttpExceptionFilter } from '../../common/filters/global-exception.filter';
import { GlobalValidationPipe } from '../../common/pipes/global-validation.pipe';
import { ArcjetGuard } from '../../common/guards/arcjet.guard';
import { SearchEventService } from '../../analytics/v2/events/search-event.service';
import { UsageMetricsService } from '../../metrics/usage-metrics.service';
import { V2SearchController } from './v2-search.controller';
import { V2SearchEnabledGuard } from './v2-search-enabled.guard';
import { V2SearchService } from './v2-search.service';
import { V2UrlMirrorsGuard } from './v2-url-mirrors.guard';
import { answerCacheKey } from './answer-cache-key';
import { CRISIS_POOL } from './crisis-pool';
import { HeadersDto } from '../../common/dto/headers.dto';

const TENANT = '7c5a0e1e-0000-4000-8000-000000000000';
const BASE = `tenant_id=${TENANT}&locale=en`;
const HEADERS = { 'x-tenant-id': TENANT, 'accept-language': 'en' };

const storedAnswer = () => ({
  search: {
    took: 1,
    timed_out: false,
    _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
    hits: { total: 0, hits: [] },
  },
  intent: {
    query: null,
    needs: [],
    urgency: { value: 'U-3', source: 'default', state: 'ask' },
  },
  clarification: { rules_version: 'r', questions: [] },
});

describe('old request names, all three routes (api-sw-old-names)', () => {
  let app: INestApplication;
  let url: string;
  const search = jest.fn();
  const pins = jest.fn();
  const selectedRegions = async () => ({
    regions: new Map(),
    lookupFailed: false,
  });

  beforeAll(async () => {
    const pass = { canActivate: () => true };
    const moduleRef = await Test.createTestingModule({
      controllers: [V2SearchController],
      providers: [
        {
          provide: V2SearchService,
          useValue: { search, pins, selectedRegions },
        },
        {
          provide: UsageMetricsService,
          useValue: { recordSearchRequest: jest.fn() },
        },
        { provide: SearchEventService, useValue: { recordV2: jest.fn() } },
      ],
    })
      .overrideGuard(V2SearchEnabledGuard)
      .useValue(pass)
      .overrideGuard(V2UrlMirrorsGuard)
      .useValue(pass)
      .overrideGuard(ArcjetGuard)
      .useValue(pass)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalPipes(new GlobalValidationPipe());
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });
  afterAll(() => app.close());
  beforeEach(() => {
    search.mockReset().mockResolvedValue(storedAnswer());
    pins.mockReset().mockResolvedValue({ pins: [] });
  });

  const call = async (
    method: 'GET' | 'POST',
    path: string,
    qs: string,
  ): Promise<{ status: number; body: any }> => {
    const res = await fetch(`${url}/search${path}?${qs}`, {
      method,
      headers: { ...HEADERS, 'content-type': 'application/json' },
      ...(method === 'POST' && { body: '{}' }),
    });
    return { status: res.status, body: await res.json() };
  };

  const ROUTES = [
    ['GET /search', 'GET', ''],
    ['GET /search/pins', 'GET', '/pins'],
    ['POST /search', 'POST', ''],
  ] as const;

  describe.each(ROUTES)('%s', (_name, method, path) => {
    it.each([
      ['limit=9999', 'limit', 'invalid_value'],
      ['limit=abc', 'limit', 'invalid_value'],
      ['lat=47', 'lng', 'missing'],
      ['lat=999&lng=1', 'lat', 'invalid_value'],
      ['needs=N-XXX-99', 'needs', 'invalid_value'],
      ['clarify=maybe', 'clarify', 'invalid_value'],
      [`query=${'a'.repeat(501)}`, 'query', 'too_long'],
      [`organization_id=${'a'.repeat(65)}`, 'organization_id', 'too_long'],
    ])('%s is a 400 that names %s', async (qs, parameter, code) => {
      const { status, body } = await call(method, path, `${BASE}&${qs}`);
      expect(status).toBe(400);
      expect(body.errors[0]).toMatchObject({ parameter, code });
    });

    it('limt=5 is a 400 that names limt', async () => {
      const { status, body } = await call(method, path, `${BASE}&limt=5`);
      expect(status).toBe(400);
      expect(body.errors[0]).toMatchObject({
        parameter: 'limt',
        code: 'unknown_parameter',
      });
    });

    it('blank age, lat and lng count as absent, not as 0', async () => {
      const { status } = await call(method, path, `${BASE}&age=&lat=&lng=`);
      expect(status).toBe(200);
      const [sent] = (path === '/pins' ? pins : search).mock.calls[0];
      expect(sent.query.age).toBeUndefined();
      expect(sent.query.coords).toBeUndefined();
    });

    it('empty text and need-list slots are a 200 (a fixed-URL chatbot sends empty slots)', async () => {
      const { status } = await call(
        method,
        path,
        `${BASE}&query=&needs=&not_needed=&passed_needs=`,
      );
      expect(status).toBe(200);
    });

    it.each([
      'coords',
      'limit',
      'relevance_cutoff',
      'query',
      'needs',
      'not_needed',
      'unanswered',
      'urgency',
      'crisis',
      'clarify',
      'town',
      'autocorrect',
      'group_by',
      'followers_per_service',
      'include_pins',
      'debug',
      'tabs',
      'need_tab',
    ])(
      '%s sent empty is a 200 and equals the answer without it',
      async (name) => {
        const sent = path ? pins : search;
        await call(method, path, BASE);
        const [[absent]] = sent.mock.calls.slice(-1);
        const { status } = await call(method, path, `${BASE}&${name}=`);
        expect(status).toBe(200);
        const [[empty]] = sent.mock.calls.slice(-1);
        expect(empty.query).toEqual(absent.query);
      },
    );

    it('empty old names give no notice and no conflict with the new name', async () => {
      const first = await call(
        method,
        path,
        `${BASE}&passed_needs=&area_match=&crisis=`,
      );
      expect(first.status).toBe(200);
      expect(first.body.notices).toBeUndefined();
      const second = await call(
        method,
        path,
        `${BASE}&passed_needs=&not_needed=N-HOU-01`,
      );
      expect(second.status).toBe(200);
      const [[sent]] = (path ? pins : search).mock.calls.slice(-1);
      expect(sent.query.not_needed).toEqual(['N-HOU-01']);
    });

    it('passed_needs gives the service not_needed and one old_parameter notice', async () => {
      const { status, body } = await call(
        method,
        path,
        `${BASE}&passed_needs=N-FOD-01`,
      );
      expect(status).toBe(200);
      const [{ query }] = (path ? pins : search).mock.calls[0];
      expect(query.not_needed).toEqual(['N-FOD-01']);
      expect(query).not.toHaveProperty('passed_needs');
      if (!path) {
        expect(body.notices).toEqual([
          expect.objectContaining({
            code: 'old_parameter',
            parameter: 'passed_needs',
            replaced_by: ['not_needed'],
          }),
        ]);
      }
    });
  });

  it('coords gives the same search as lat and lng, with one old_parameter notice', async () => {
    const old = await call('GET', '', `${BASE}&coords=-88.1,41.8`);
    const fresh = await call('GET', '', `${BASE}&lat=41.8&lng=-88.1`);
    expect(old.status).toBe(200);
    expect(fresh.status).toBe(200);
    const [[a], [b]] = search.mock.calls;
    expect(a.query.coords).toEqual([-88.1, 41.8]);
    expect(a.query).toEqual(b.query);
    expect(old.body.notices).toEqual([
      expect.objectContaining({
        code: 'old_parameter',
        parameter: 'coords',
        replaced_by: ['lat', 'lng'],
      }),
    ]);
    expect(fresh.body.notices).toBeUndefined();
  });

  it('coords with a different lat is a 400, and lat out of range is a 400', async () => {
    const clash = await call('GET', '', `${BASE}&coords=-88,41&lat=40`);
    expect(clash.status).toBe(400);
    const range = await call('GET', '', `${BASE}&lat=91&lng=0`);
    expect(range.status).toBe(400);
    expect(range.body.errors[0]).toMatchObject({ parameter: 'lat' });
  });

  it('the new forms give no old_parameter notice', async () => {
    const { body } = await call(
      'GET',
      '',
      `${BASE}&not_needed=N-FOD-01&crisis=no`,
    );
    expect(body.notices).toBeUndefined();
  });

  it('clarify=never reaches the service as it is, with no notice', async () => {
    const { status, body } = await call('GET', '', `${BASE}&clarify=never`);
    expect(status).toBe(200);
    expect(search.mock.calls[0][0].query.clarify).toBe('never');
    expect(body.notices).toBeUndefined();
  });

  it('an unknown clarify value is a 400, and questions is an unknown parameter', async () => {
    const bad = await call('GET', '', `${BASE}&clarify=some`);
    expect(bad.status).toBe(400);
    const gone = await call('GET', '', `${BASE}&questions=all`);
    expect(gone.status).toBe(400);
    expect(gone.body.errors[0]).toMatchObject({
      parameter: 'questions',
      code: 'unknown_parameter',
    });
  });

  it('crisis=declined and area_match are accepted with one notice each', async () => {
    const { status, body } = await call(
      'GET',
      '',
      `${BASE}&crisis=declined&area_match=any`,
    );
    expect(status).toBe(200);
    expect(search.mock.calls[0][0].query.crisis).toBe('no');
    expect(search.mock.calls[0][0].query).not.toHaveProperty('area_match');
    expect(body.notices.map((n: any) => n.parameter)).toEqual([
      'crisis',
      'area_match',
    ]);
  });

  it('passed_needs and not_needed with different codes are one list', async () => {
    const { status } = await call(
      'GET',
      '',
      `${BASE}&passed_needs=N-FOD-01,N-HOU-01&not_needed=N-HOU-01`,
    );
    expect(status).toBe(200);
    const { query } = search.mock.calls[search.mock.calls.length - 1][0];
    expect(query.not_needed).toEqual(['N-HOU-01', 'N-FOD-01']);
  });

  it('old and new name with different values is a 400 that names both', async () => {
    const { status, body } = await call(
      'GET',
      '',
      `${BASE}&coords=-122.3,47.6&lng=-121.3&lat=47.6`,
    );
    expect(status).toBe(400);
    expect(body.message.toString()).toContain('coords');
    expect(body.message.toString()).toContain('lng');
  });

  it('the old and the new form give one cache key, and the notice is not in the cached answer', async () => {
    const keyOf = () => {
      const { query } = search.mock.calls[search.mock.calls.length - 1][0];
      return answerCacheKey({
        headers: HEADERS as HeadersDto,
        query,
        cutoffWindow: false,
        crisisPool: CRISIS_POOL,
      });
    };
    const stored = storedAnswer();
    search.mockResolvedValue(stored);
    const old = await call(
      'GET',
      '',
      `${BASE}&query=rent&passed_needs=N-FOD-01&crisis=declined`,
    );
    const oldKey = keyOf();
    const fresh = await call(
      'GET',
      '',
      `${BASE}&query=rent&not_needed=N-FOD-01&crisis=no`,
    );
    expect(keyOf()).toBe(oldKey);
    expect(old.body.notices).toHaveLength(2);
    expect(fresh.body.notices).toBeUndefined();
    expect(stored).not.toHaveProperty('notices');
    expect(JSON.stringify(stored)).not.toContain('old_parameter');
  });

  const post = async (body: unknown) => {
    const res = await fetch(`${url}/search?${BASE}`, {
      method: 'POST',
      headers: { ...HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };

  it.each([
    [{ limt: 5 }, 'limt', 'unknown_parameter'],
    [{ geometry: { type: 'Nope' } }, 'geometry', 'invalid_value'],
  ])('POST body %j is a 400 that names %s', async (sent, parameter, code) => {
    const { status, body } = await post(sent);
    expect(status).toBe(400);
    expect(body.errors[0]).toMatchObject({ parameter, code });
    expect(search).not.toHaveBeenCalled();
  });

  it('POST with a GeoJSON geometry body still searches with it', async () => {
    const geometry = { type: 'Point', coordinates: [-120, 47] };
    const { status } = await post({ geometry });
    expect(status).toBe(200);
    expect(search.mock.calls[0][0].body).toEqual({ geometry });
  });
});
