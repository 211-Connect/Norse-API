import { getMetadataStorage } from 'class-validator';
import { HeadersDto } from '../../common/dto/headers.dto';
import {
  AnswerCacheRequest,
  PAGE_ONLY_FIELDS,
  answerCacheKey,
  listOrderCacheKey,
} from './answer-cache-key';
import { CRISIS_POOL } from './crisis-pool';
import { V2SearchQueryDto } from './dto/v2-search-query.dto';
import { V2SearchQueryPipe } from './v2-search-query.pipe';

const TENANT = '11111111-1111-4111-8111-111111111111';

const requestOf = (
  query: V2SearchQueryDto,
  over: Partial<AnswerCacheRequest> = {},
): AnswerCacheRequest => ({
  headers: { 'x-tenant-id': TENANT, 'accept-language': 'en' } as HeadersDto,
  query,
  cutoffWindow: true,
  crisisPool: CRISIS_POOL,
  town: 'auto',
  ...over,
});

const queryWith = (over: Record<string, unknown> = {}): V2SearchQueryDto =>
  Object.assign(new V2SearchQueryDto(), { query: 'food', ...over });

const keyWith = (over: Record<string, unknown>, tab = 'all_results') =>
  listOrderCacheKey(requestOf(queryWith(over)), tab);

const REQUEST_FIELDS = [
  ...new Set([
    'coords',
    ...getMetadataStorage()
      .getTargetValidationMetadatas(V2SearchQueryDto, '', true, false)
      .map((rule) => rule.propertyName),
  ]),
];

const parsed = async (url: string): Promise<V2SearchQueryDto> =>
  (await new V2SearchQueryPipe().transform(
    Object.fromEntries(
      [...new URLSearchParams(url)].map(([name, value]) => {
        const filter = /^filters\[(.+)\]$/.exec(name);
        return filter ? ['filters', { [filter[1]]: value }] : [name, value];
      }),
    ),
    { type: 'query', metatype: V2SearchQueryDto },
  )) as V2SearchQueryDto;

const NORSE_END = `group_by=service&tenant_id=${TENANT}&locale=es`;
const NORSE_PLACE =
  'group_by=service&lat=47.7&lng=-120.7&not_needed=N-WRK' +
  `&tenant_id=${TENANT}&locale=es`;
const NORSE_PICKS =
  'query=rent+help&needs=N-HOU-02%2CN-FOD&not_needed=N-WRK' +
  '&unanswered=N-TRN&urgency=U-2&crisis=no&clarify=never';

const NORSE_PAGES: [string, string, string, string][] = [
  [
    'text only',
    'all_results',
    `query=food&limit=100&include_pins=true&${NORSE_END}`,
    `query=food&page=2&limit=100&${NORSE_END}`,
  ],
  [
    'a place, a filter and the list All',
    'all_results',
    `query=food&location=Yakima&limit=100&include_pins=true&relevance_cutoff=loose&filters%5Bfacet.languages%5D=Spanish&distance=25&${NORSE_PLACE}`,
    `query=food&location=Yakima&page=2&limit=100&relevance_cutoff=loose&filters%5Bfacet.languages%5D=Spanish&distance=25&${NORSE_PLACE}`,
  ],
  [
    'a region and a name sort',
    'all_results',
    `query=rent+help&town=off&autocorrect=off&sort=name&limit=100&include_pins=true&region=county%3A53033&${NORSE_END}`,
    `query=rent+help&town=off&autocorrect=off&page=2&sort=name&limit=100&region=county%3A53033&${NORSE_END}`,
  ],
  [
    'picked needs, all results',
    'all_results',
    `${NORSE_PICKS}&limit=100&include_pins=true&tabs=need&${NORSE_END}`,
    `${NORSE_PICKS}&page=2&limit=100&${NORSE_END}`,
  ],
  [
    'picked needs, one need tab',
    'N-HOU',
    `${NORSE_PICKS}&limit=100&include_pins=true&tabs=need&${NORSE_END}`,
    `${NORSE_PICKS}&page=2&limit=100&need_tab=N-HOU&${NORSE_END}`,
  ],
];

describe('listOrderCacheKey', () => {
  it('leaves out only the fields that choose a page of a list', () => {
    expect([...PAGE_ONLY_FIELDS].sort()).toEqual([
      'include_pins',
      'limit',
      'need_tab',
      'page',
      'tabs',
    ]);
    expect(REQUEST_FIELDS).toEqual(expect.arrayContaining(PAGE_ONLY_FIELDS));
    expect(REQUEST_FIELDS.length).toBeGreaterThan(25);
  });

  it.each(REQUEST_FIELDS)('request field %s', (field) => {
    const changed = keyWith({ [field]: 'another value' });
    const pageOnly = (PAGE_ONLY_FIELDS as readonly string[]).includes(field);
    expect(changed === keyWith({})).toBe(pageOnly);
  });

  it('changes with a field added later', () => {
    expect(keyWith({ brand_new_param: 'x' })).not.toBe(keyWith({}));
  });

  it('changes with the tab, the tenant, the locale, the body, the town and the rule settings', () => {
    const query = queryWith();
    const keys = [
      listOrderCacheKey(requestOf(query), 'all_results'),
      listOrderCacheKey(requestOf(query), 'N-HOU'),
      ...(
        [
          { headers: { 'x-tenant-id': 't2', 'accept-language': 'en' } },
          { headers: { 'x-tenant-id': TENANT, 'accept-language': 'es' } },
          { body: { geometry: { type: 'Point', coordinates: [1, 1] } } },
          { town: 'off' },
          { cutoffWindow: false },
          { crisisPool: { ...CRISIS_POOL, cutoff: 0.4 } },
        ] as Partial<AnswerCacheRequest>[]
      ).map((over) => listOrderCacheKey(requestOf(query, over), 'all_results')),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('holds the tenant and no search text, and is never the key of an answer', () => {
    const request = requestOf(queryWith());
    const key = listOrderCacheKey(request, 'all_results');
    expect(key).toMatch(new RegExp(`^list-order:v2:${TENANT}:[0-9a-f]{64}$`));
    expect(key.split(':').pop()).not.toBe(
      answerCacheKey(request).split(':').pop(),
    );
  });

  it.each(NORSE_PAGES)(
    'gives one key for the page 1 and page 2 calls of Norse: %s',
    async (_name, tab, first, second) => {
      const [page1, page2] = await Promise.all([first, second].map(parsed));
      expect([page1.page, page2.page]).toEqual([1, 2]);
      expect(listOrderCacheKey(requestOf(page2), tab)).toBe(
        listOrderCacheKey(requestOf(page1), tab),
      );
      expect(answerCacheKey(requestOf(page2))).not.toBe(
        answerCacheKey(requestOf(page1)),
      );
    },
  );
});
