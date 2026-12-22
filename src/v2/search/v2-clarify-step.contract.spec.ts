jest.mock('@arcjet/nest', () => ({ ARCJET: 'ARCJET' }));
import { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { HttpExceptionFilter } from '../../common/filters/global-exception.filter';
import { ArcjetGuard } from '../../common/guards/arcjet.guard';
import {
  CdnCacheControlInterceptor,
  markNotStorable,
} from '../../common/interceptors/cdn-cache-control.interceptor';
import { SearchEventService } from '../../analytics/v2/events/search-event.service';
import { UsageMetricsService } from '../../metrics/usage-metrics.service';
import { V2SearchController } from './v2-search.controller';
import { V2SearchEnabledGuard } from './v2-search-enabled.guard';
import { V2SearchService } from './v2-search.service';
import { V2UrlMirrorsGuard } from './v2-url-mirrors.guard';
import { answerCacheKey } from './answer-cache-key';
import { toSwitchDayAnswer } from './answer';
import { CRISIS_POOL } from './crisis-pool';
import { HeadersDto } from '../../common/dto/headers.dto';

const TENANT = '7c5a0e1e-0000-4000-8000-000000000000';
const BASE = `tenant_id=${TENANT}&locale=en&query=help`;
const HEADERS = { 'x-tenant-id': TENANT, 'accept-language': 'en' };

const needOption = (value: string) => ({
  label: value,
  parameter: 'needs',
  value,
  results_count: 1,
});
const question = (over: Record<string, unknown>) => ({
  about: '',
  placement: 'with_results',
  stem: 'stem',
  options: [],
  multi_select: true,
  allow_other: true,
  none_of_these: true,
  ...over,
});
const emergency = question({
  kind: 'emergency',
  type: 'emergency',
  placement: 'popup',
  hotlines: [{ label: '988', number: '988' }],
});
const need = question({
  kind: 'start',
  type: 'need',
  placement: 'before_results',
  options: [needOption('N-FOD'), needOption('N-FOD-02')],
});
const urgency = question({ kind: 'urgency_ask', type: 'urgency' });
const broaden = question({
  kind: 'broaden',
  type: 'need',
  options: [needOption('N-HOU'), needOption('N-HOU-01')],
});
const EVERY = [emergency, need, urgency, broaden];

const storedAnswer = (questions: object[] = EVERY): any => ({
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
  clarification: {
    rules_version: 'r',
    questions,
    notice: { kind: 'may_not_match', text: 'pick what you need below' },
    phone_line: { label: '211', number: '211' },
  },
});

describe('clarify=step', () => {
  let app: INestApplication;
  let url: string;
  const search = jest.fn();
  const pins = jest.fn();
  const recordV2 = jest.fn();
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
        { provide: SearchEventService, useValue: { recordV2 } },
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
    app.useGlobalInterceptors(
      new CdnCacheControlInterceptor(app.get(Reflector)),
    );
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });
  afterAll(() => app.close());
  beforeEach(() => {
    search.mockReset().mockResolvedValue(storedAnswer());
    pins.mockReset().mockResolvedValue({ pins: [] });
    recordV2.mockReset();
  });

  const call = async (
    method: 'GET' | 'POST',
    path: string,
    extra: string,
  ): Promise<{
    status: number;
    text: string;
    body: any;
    cacheControl: string;
  }> => {
    const res = await fetch(`${url}/search${path}?${BASE}${extra}`, {
      method,
      headers: { ...HEADERS, 'content-type': 'application/json' },
      ...(method === 'POST' && { body: '{}' }),
    });
    const text = await res.text();
    return {
      status: res.status,
      text,
      body: JSON.parse(text),
      cacheControl: res.headers.get('cache-control'),
    };
  };
  const lastQuery = () => search.mock.calls[search.mock.calls.length - 1][0];
  const kindsOf = (body: any) => body.questions.map((q: any) => q.kind);
  const keyOfLastQuery = () =>
    answerCacheKey({
      headers: HEADERS as HeadersDto,
      query: lastQuery().query,
      cutoffWindow: false,
      crisisPool: CRISIS_POOL,
    });

  describe.each(['GET', 'POST'] as const)('%s /search', (method) => {
    it.each([
      ['the safety question', EVERY, '', ['emergency']],
      ['the urgency question', [need, urgency], '', ['urgency']],
      ['urgency when auto has none', [need], '', ['urgency']],
      ['need after urgency', [need, broaden], '&urgency=U-1', ['narrow']],
      ['need after U-X', EVERY, '&urgency=U-X', ['narrow']],
      ['need after a crisis answer', [urgency, need], '&crisis=no', ['narrow']],
      ['the hotlines after crisis=yes', EVERY, '&crisis=yes', ['emergency']],
      ['no question', [broaden], '&urgency=U-1', []],
    ])('step gives %s', async (_name, questions, sent, kinds) => {
      search.mockResolvedValue(storedAnswer(questions));
      const { status, body } = await call(method, '', `&clarify=step${sent}`);
      expect(status).toBe(200);
      expect(kindsOf(body)).toEqual(kinds);
      expect(body.phone_line).toBeDefined();
    });

    it('the service sees clarify=auto, so step and auto share one cache key', async () => {
      await call(method, '', '&clarify=step');
      expect(lastQuery().query.clarify).toBe('auto');
      const stepKey = keyOfLastQuery();
      await call(method, '', '&clarify=auto');
      expect(keyOfLastQuery()).toBe(stepKey);
      await call(method, '', '&clarify=never');
      expect(keyOfLastQuery()).not.toBe(stepKey);
    });
  });

  it('pins accepts step', async () => {
    const { status } = await call('GET', '/pins', '&clarify=step');
    expect(status).toBe(200);
  });

  it('step does not change the stored answer that auto reads', async () => {
    const stored = storedAnswer();
    const before = JSON.stringify(stored);
    search.mockResolvedValue(stored);
    const first = await call('GET', '', '&clarify=step');
    const full = await call('GET', '', '&clarify=auto');
    const last = await call('GET', '', '&clarify=step');
    expect(kindsOf(first.body)).toEqual(['emergency']);
    expect(kindsOf(full.body)).toEqual([
      'emergency',
      'narrow',
      'urgency',
      'broaden',
    ]);
    expect(kindsOf(last.body)).toEqual(['emergency']);
    expect(JSON.stringify(stored)).toBe(before);
  });

  it.each(['GET', 'POST'] as const)(
    '%s: auto and never are the untouched switch-day answer',
    async (method) => {
      const stored = storedAnswer();
      search.mockResolvedValue(stored);
      const expected = JSON.stringify(
        toSwitchDayAnswer(storedAnswer(), {
          debug: false,
          place: { regions: new Map(), lookupFailed: false },
          locale: 'en',
          oldNames: [],
        }),
      );
      const absent = await call(method, '', '');
      const auto = await call(method, '', '&clarify=auto');
      const never = await call(method, '', '&clarify=never');
      expect(auto.text).toBe(absent.text);
      expect(auto.text).toBe(expected);
      expect(never.text).toBe(expected);
    },
  );

  it('optional questions off: step adds none, and no answer shows the mark', async () => {
    const stored = { ...storedAnswer([]), optional_questions_off: true };
    search.mockResolvedValue(stored);
    const step = await call('GET', '', '&clarify=step');
    const auto = await call('GET', '', '&clarify=auto');
    expect(kindsOf(step.body)).toEqual([]);
    expect(step.body).not.toHaveProperty('optional_questions_off');
    expect(auto.body).not.toHaveProperty('optional_questions_off');
  });

  it('need_names names only the codes the step answer holds', async () => {
    search.mockResolvedValue(storedAnswer([urgency, need, broaden]));
    const { body } = await call('GET', '', '&clarify=step&urgency=U-1');
    expect(Object.keys(body.need_names).sort()).toEqual(['N-FOD', 'N-FOD-02']);
  });

  it.each([
    ['en', 'Food & Water'],
    ['es', 'Comida y agua'],
  ])('need_names are in the request language: %s', async (lang, area) => {
    search.mockResolvedValue(storedAnswer([need]));
    const res = await fetch(
      `${url}/search?tenant_id=${TENANT}&locale=${lang}&query=help`,
      { headers: { ...HEADERS, 'accept-language': lang } },
    );
    const body: any = await res.json();
    expect(body.need_names['N-FOD']).toBe(area);
  });

  it('the search event records what the person was shown', async () => {
    const stored = storedAnswer();
    search.mockResolvedValue(stored);
    await call('GET', '', '&clarify=step');
    expect(recordV2.mock.calls[0][1].response.clarification.questions).toEqual([
      emergency,
    ]);
    await call('GET', '', '&clarify=auto');
    expect(recordV2.mock.calls[1][1].response).toBe(stored);
  });

  it('an answer marked not storable stays not storable with step', async () => {
    const calm = await call('GET', '', '&clarify=step');
    expect(calm.cacheControl).toContain('public');
    search.mockResolvedValue(markNotStorable(storedAnswer()));
    const marked = await call('GET', '', '&clarify=step');
    expect(marked.cacheControl).toContain('no-store');
  });

  it.each(['STEP', 'steps'])('clarify=%s is a 400', async (value) => {
    const { status } = await call('GET', '', `&clarify=${value}`);
    expect(status).toBe(400);
  });
});
