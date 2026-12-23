import { HeadersDto } from '../../common/dto/headers.dto';
import { V2SearchQueryDto } from './dto/v2-search-query.dto';
import { CRISIS_POOL } from './crisis-pool';
import {
  ANSWER_CACHE_KEY_VERSION,
  AnswerCacheRequest,
  answerCacheKey,
} from './answer-cache-key';
import { ELIGIBILITY_DEMOTE } from '../rules/config';

const base = (): AnswerCacheRequest => ({
  headers: {
    'x-tenant-id': '11111111-1111-4111-8111-111111111111',
    'accept-language': 'en',
  } as HeadersDto,
  query: Object.assign(new V2SearchQueryDto(), {
    query: 'food near me',
    coords: [-120.7, 47.7],
    distance: 10,
    needs: ['N-HOU-02'],
    page: 1,
    limit: 25,
  }),
  cutoffWindow: false,
  crisisPool: CRISIS_POOL,
});

const withQuery = (over: Record<string, unknown>): AnswerCacheRequest => {
  const request = base();
  Object.assign(request.query, over);
  return request;
};

describe('answerCacheKey', () => {
  it('changes between group_by service and location', () => {
    expect(answerCacheKey(withQuery({ group_by: 'service' }))).not.toBe(
      answerCacheKey(withQuery({ group_by: 'location' })),
    );
  });

  it('uses key version 11', () => {
    expect(ANSWER_CACHE_KEY_VERSION).toBe(11);
  });

  it('is stable for equal requests, whatever the field order', () => {
    const reordered = base();
    reordered.query = Object.assign(
      new V2SearchQueryDto(),
      Object.fromEntries(Object.entries(base().query).reverse()),
    );
    expect(answerCacheKey(reordered)).toBe(answerCacheKey(base()));
  });

  it('holds the tenant and no search text', () => {
    const key = answerCacheKey(base());
    expect(key).toMatch(
      /^answer:v2:11111111-1111-4111-8111-111111111111:[0-9a-f]{64}$/,
    );
  });

  it.each<[string, Record<string, unknown>]>([
    ['query', { query: 'food near me ' }],
    ['coords', { coords: [-120.7, 47.8] }],
    ['distance', { distance: 11 }],
    ['needs', { needs: ['N-HOU-03'] }],
    ['not_needed', { not_needed: ['N-HOU-02'] }],
    ['urgency', { urgency: 'U-2' }],
    ['clarify', { clarify: 'never' }],
    ['group_by', { group_by: 'location' }],
    ['followers_per_service', { followers_per_service: 0 }],
    ['page', { page: 2 }],
    ['limit', { limit: 26 }],
    ['sort', { sort: 'distance' }],
    ['taxonomy', { taxonomy: ['BD-1800'] }],
    ['filters', { filters: { county: ['King'] } }],
    ['region', { region: 'king' }],
    ['relevance_cutoff', { relevance_cutoff: 'on' }],
    ['relevance_cutoff loose', { relevance_cutoff: 'loose' }],
    ['a field added later', { brand_new_param: 'x' }],
  ])('changes with %s', (_name, over) => {
    expect(answerCacheKey(withQuery(over))).not.toBe(answerCacheKey(base()));
  });

  it('changes with the tenant, the locale, the body, the rule switch and the crisis pool values', () => {
    const tenant = base();
    tenant.headers = {
      ...tenant.headers,
      'x-tenant-id': '22222222-2222-4222-8222-222222222222',
    };
    const locale = base();
    locale.headers = { ...locale.headers, 'accept-language': 'es' };
    const body = (x: number): AnswerCacheRequest => ({
      ...base(),
      body: { geometry: { type: 'Point', coordinates: [x, 1] } },
    });
    const keys = [
      base(),
      tenant,
      locale,
      body(1),
      body(2),
      { ...base(), cutoffWindow: true },
      { ...base(), crisisPool: { ...CRISIS_POOL, cutoff: 0.4 } },
      { ...base(), crisisPool: { ...CRISIS_POOL, grade: 0.25 } },
    ].map(answerCacheKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each(['step', 'floor'] as const)(
    'changes with the eligibility demote %s',
    (field) => {
      const before = answerCacheKey(base());
      const saved = ELIGIBILITY_DEMOTE[field];
      ELIGIBILITY_DEMOTE[field] = saved / 2;
      try {
        expect(answerCacheKey(base())).not.toBe(before);
      } finally {
        ELIGIBILITY_DEMOTE[field] = saved;
      }
    },
  );

  it.each(['CHILD_MAX_BELOW', 'OLDER_MIN'])(
    'changes when %s changes',
    (name) => {
      const digestWith = (over: Record<string, number>): string => {
        let digest = '';
        try {
          jest.isolateModules(() => {
            jest.doMock('../rules/eligibility-settings', () => ({
              ...jest.requireActual('../rules/eligibility-settings'),
              ...over,
            }));
            digest = require('./answer-cache-key').eligibilityDemoteDigest();
          });
        } finally {
          jest.dontMock('../rules/eligibility-settings');
        }
        return digest;
      };
      expect(digestWith({ [name]: 1 })).not.toBe(digestWith({ [name]: 2 }));
    },
  );

  describe('town', () => {
    it('keeps the key of a request with no town field', () => {
      expect(answerCacheKey(base())).toMatch(
        /^answer:v2:11111111-1111-4111-8111-111111111111:[0-9a-f]{64}$/,
      );
      expect(answerCacheKey({ ...base(), town: undefined })).toBe(
        answerCacheKey(base()),
      );
    });

    it('changes with the town and its kind', () => {
      const keys = [
        undefined,
        'none',
        'apply:place:5367000',
        'apply:place:5380010',
        'offer:place:5301920,place:5325160',
      ].map((town) => answerCacheKey({ ...base(), town }));
      expect(new Set(keys).size).toBe(keys.length);
    });
  });
});
