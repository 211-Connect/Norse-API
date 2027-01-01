import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { HybridSearchService } from './hybrid-search.service';
import { v1Of } from './testing/v1-of';
import { SearchUtilsService } from './search-utils.service';
import { buildLexicalShouldClauses } from './internal/ranking/summed-score';
import { TenantConfigService } from '../cms-config/tenant-config.service';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { createMetricsServiceMock } from 'src/metrics/testing/metrics-service.mock';
import { MetricsService } from 'src/metrics/metrics.service';
import { wordRarityCacheKey } from './internal/cache-key/word-rarity-cache-key';

const headers = {
  'x-tenant-id': 'tenant-a',
  'accept-language': 'en',
} as any;

const hitsOf = (ids: string[]) => ({
  hits: { hits: ids.map((id) => ({ _id: id })) },
});

const mainResponse = {
  took: 5,
  timed_out: false,
  _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
  hits: {
    total: { value: 1, relation: 'eq' },
    hits: [
      {
        _index: 'hybrid_search_resources_en',
        _id: 'doc-1',
        _score: 42,
        _source: { name: 'Shelter', facets: {}, facets_en: {} },
      },
    ],
  },
  aggregations: {},
};

const isRarity = (r: any) => r.size === 0 && !!r.aggs?.df;
const isList = (r: any) => r._source === false && r.size === 100;

/** Every object in a request tree that has a `fuzziness` key. */
const fuzzyClauses = (node: any, out: any[] = []): any[] => {
  if (Array.isArray(node)) node.forEach((n) => fuzzyClauses(n, out));
  else if (node && typeof node === 'object') {
    if ('fuzziness' in node) out.push(node);
    Object.values(node).forEach((v) => fuzzyClauses(v, out));
  }
  return out;
};
const hasFuzziness = (r: any) => JSON.stringify(r).includes('"fuzziness"');

describe('HybridSearchService - typo clause rarity gate (ISS-2793)', () => {
  let service: HybridSearchService;
  let requests: any[];
  let rarityRequests: any[];
  let spellRequests: any[];
  let docsByWord: Record<string, number>;
  let rarityFails: boolean;
  let orgNameDocs: number;
  let tenantHasSuggestion: number;
  let spellPartial: boolean;
  let suggestions: Record<string, { text: string; freq: number }[]> | undefined;
  let cacheStore: Map<string, unknown>;
  let setManyCalls: Record<string, unknown>[];

  const build = async () => {
    requests = [];
    rarityRequests = [];
    spellRequests = [];
    setManyCalls = [];
    cacheStore = new Map();
    const esSearch = jest.fn((req: any) => {
      if (req.index === 'hybrid_taxonomies') {
        return Promise.resolve({ hits: { hits: [] } });
      }
      if (isRarity(req)) {
        rarityRequests.push(req);
        if (rarityFails) return Promise.reject(new Error('es down'));
        const buckets: Record<string, { doc_count: number }> = {};
        for (const [k, clause] of Object.entries<any>(
          req.aggs.df.filters.filters,
        )) {
          buckets[k] = {
            doc_count: k.startsWith('c')
              ? (docsByWord[clause.multi_match.query] ?? 100)
              : k.startsWith('w')
                ? 50
                : 0,
          };
        }
        return Promise.resolve({
          hits: { total: { value: 1000, relation: 'eq' }, hits: [] },
          aggregations: { df: { buckets } },
        });
      }
      if (req.aggs?.t) {
        return Promise.resolve({
          aggregations: {
            t: {
              buckets: Object.fromEntries(
                Object.keys(req.aggs.t.filters.filters).map((k) => [
                  k,
                  {
                    doc_count: k.startsWith('o')
                      ? orgNameDocs
                      : tenantHasSuggestion,
                  },
                ]),
              ),
            },
          },
        });
      }
      if (req.aggs?.i) {
        spellRequests.push(req);
        return Promise.resolve({
          timed_out: spellPartial,
          aggregations: {
            i: {
              buckets: Object.fromEntries(
                Object.keys(req.aggs.i.filters.filters).map((k) => [
                  k,
                  { doc_count: 0 },
                ]),
              ),
            },
          },
        });
      }
      if (req.suggest) {
        spellRequests.push(req);
        return Promise.resolve({
          ...(suggestions && {
            suggest: Object.fromEntries(
              Object.entries<any>(req.suggest).map(([k, v]) => [
                k,
                [{ options: suggestions![v.text] ?? [] }],
              ]),
            ),
          }),
        });
      }
      requests.push(req);
      if (isList(req)) return Promise.resolve(hitsOf(['a', 'b']));
      return Promise.resolve(mainResponse);
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HybridSearchService,
        {
          provide: ElasticsearchService,
          useValue: { search: esSearch, count: jest.fn() },
        },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'EMBEDDING_BASE_URL') return 'https://embed.example';
              if (key === 'EMBEDDING_MODEL') return 'model-x';
              if (key === 'RUNPOD_API_KEY') return 'key';
              return undefined;
            }),
          },
        },
        {
          provide: TenantConfigService,
          useValue: {
            getFacets: jest.fn().mockResolvedValue([]),
            getSearchConfig: jest.fn().mockResolvedValue({}),
          },
        },
        {
          provide: RequestCacheService,
          useValue: {
            getOrSet: jest.fn((_k: any, f: any) => f()),
            getMany: jest.fn((keys: string[]) =>
              Promise.resolve(keys.map((k) => cacheStore.get(k))),
            ),
            setMany: jest.fn((entries: Record<string, unknown>) => {
              setManyCalls.push(entries);
              Object.entries(entries).forEach(([k, v]) => cacheStore.set(k, v));
              return Promise.resolve();
            }),
            deleteMany: jest.fn().mockResolvedValue(undefined),
          },
        },
        { provide: MetricsService, useValue: createMetricsServiceMock() },
      ],
    }).compile();

    service = module.get<HybridSearchService>(HybridSearchService);
    jest.spyOn(service, 'embedQuery').mockResolvedValue([0.1, 0.2, 0.3, 0.4]);
  };

  const run = (
    query: string,
    searchOf = (options: any): Promise<any> => service.searchHybrid(options),
  ) =>
    searchOf({
      headers,
      query: {
        query,
        page: 1,
        limit: 25,
        filters: {},
        distance: 0,
        taxonomy: [] as string[],
      } as any,
    } as any);

  const searchRequests = () => requests;
  const keywordLists = () =>
    requests.filter((r) => isList(r) && !r.query.script_score);

  beforeEach(async () => {
    docsByWord = {};
    rarityFails = false;
    orgNameDocs = 0;
    tenantHasSuggestion = 40;
    spellPartial = false;
    suggestions = { homless: [{ text: 'homeless', freq: 5221 }] };
    await build();
  });

  it('drops both typo clauses when every content word has 6 or more documents', async () => {
    docsByWord = { food: 6, shelter: 600 };
    await run('food shelter');
    expect(keywordLists().length).toBeGreaterThan(0);
    for (const r of searchRequests()) expect(hasFuzziness(r)).toBe(false);
  });

  it('keeps both typo clauses when a word has exactly 5 documents (5 keeps, 6 drops)', async () => {
    docsByWord = { food: 600, shelter: 5 };
    await run('food shelter');
    const kw = keywordLists()[0];
    const clauses = fuzzyClauses(kw);
    expect(clauses).toHaveLength(2);
    const should = kw.query.bool.should as any[];
    expect(should.some((c) => c.multi_match?.fuzziness)).toBe(true);
    expect(
      should.some(
        (c) =>
          c.nested?.path === 'taxonomies' &&
          c.nested.query.multi_match?.fuzziness,
      ),
    ).toBe(true);
  });

  const eligibilityQueries = (node: any): string[] =>
    node && typeof node === 'object'
      ? Object.entries<any>(node).flatMap(([key, value]) => [
          ...(key === 'service.eligibility' ? [value.query] : []),
          ...(key === 'multi_match' &&
          value.fields.includes('service.eligibility')
            ? [value.query]
            : []),
          ...eligibilityQueries(value),
        ])
      : [];

  it('v2 reads the eligibility text in the keyword list and the rarity count', async () => {
    await run('homebound meals');
    expect(eligibilityQueries(keywordLists()[0])).toEqual(['homebound meals']);
    expect(
      rarityRequests[0].aggs.df.filters.filters.c0.multi_match.fields,
    ).toContain('service.eligibility');
  });

  it('a function word never matches the eligibility text: "ride to work" is no "want to work"', async () => {
    await run('ride to work');
    expect(eligibilityQueries(keywordLists()[0])).toEqual(['ride work']);
  });

  it('a query of only function words matches no eligibility text', async () => {
    await run('and the of');
    expect(eligibilityQueries(keywordLists()[0])).toEqual(['']);
  });

  it('reads the eligibility text with the typed words when the rarity probe rejects', async () => {
    rarityFails = true;
    await run('ride to work');
    expect(eligibilityQueries(keywordLists()[0])).toEqual(['ride to work']);
  });

  it('v1 never reads the eligibility text', async () => {
    await run('homebound meals', (options) => v1Of(service).search(options));
    expect(searchRequests().length).toBeGreaterThan(0);
    expect(JSON.stringify(searchRequests())).not.toContain(
      'service.eligibility',
    );
  });

  it('keeps the typo clauses when a word has 0 documents', async () => {
    docsByWord = { food: 600, shelter: 0 };
    await run('food shelter');
    expect(fuzzyClauses(keywordLists()[0])).toHaveLength(2);
  });

  it('keeps the typo clauses and still searches when the rarity probe rejects', async () => {
    rarityFails = true;
    const res = await run('food shelter');
    expect(res.search.hits.hits.length).toBeGreaterThan(0);
    expect(fuzzyClauses(keywordLists()[0])).toHaveLength(2);
  });

  it('keeps the typo clauses for a query of only function words', async () => {
    await run('and the of');
    expect(rarityRequests).toHaveLength(0);
    expect(fuzzyClauses(keywordLists()[0])).toHaveLength(2);
  });

  it('keeps the typo clauses for 12 or more content words, all common', async () => {
    const words = Array.from({ length: 13 }, (_, i) => `wordnumber${i}x`);
    docsByWord = Object.fromEntries(words.map((w) => [w, 900]));
    await run(words.join(' '));
    expect(fuzzyClauses(keywordLists()[0])).toHaveLength(2);
  });

  it('treats a cached entry without docs as a miss and writes docs back', async () => {
    docsByWord = { food: 600, shelter: 600 };
    cacheStore.set(wordRarityCacheKey('tenant-a', 'en', 'food'), {
      idf: 1.2,
      split: null,
    });
    await run('food shelter');
    expect(rarityRequests).toHaveLength(1);
    const filters = rarityRequests[0].aggs.df.filters.filters;
    expect(Object.keys(filters)).toContain('c0');
    expect(filters.c0.multi_match.query).toBe('food');
    const written = cacheStore.get(
      wordRarityCacheKey('tenant-a', 'en', 'food'),
    ) as any;
    expect(written.docs).toBe(600);
    expect(setManyCalls.length).toBeGreaterThan(0);
  });

  it('sends one probe with w, c and split buckets; c is a multi_match on the shared recall fields', async () => {
    await run('food shelter');
    expect(rarityRequests).toHaveLength(1);
    const filters = rarityRequests[0].aggs.df.filters.filters;
    expect(Object.keys(filters)).toEqual(
      expect.arrayContaining(['w0', 'w1', 'c0', 'c1']),
    );
    expect(Object.keys(filters).some((k) => k.startsWith('s'))).toBe(true);
    expect(filters.c0).toEqual({
      multi_match: {
        query: 'food',
        fields: SearchUtilsService.V2_GENERAL_RECALL_FIELDS,
      },
    });
    expect(filters.c1.multi_match.query).toBe('shelter');
  });

  it('v1: no rarity request, typo clauses present, clauses equal the null-rarity build', async () => {
    await run('food shelter', (options) => v1Of(service).search(options));
    expect(rarityRequests).toHaveLength(0);
    const sent = JSON.stringify(requests);
    expect(sent).toContain('"fuzziness"');
    const built = buildLexicalShouldClauses('food shelter', null) as any[];
    expect(fuzzyClauses(built)).toHaveLength(2);
    for (const clause of built) {
      expect(sent).toContain(JSON.stringify(clause));
    }
  });

  it('typoClauses false removes exactly the two typo clauses and keeps every other clause in place', () => {
    const kept = buildLexicalShouldClauses('food shelter', null) as any[];
    const gated = buildLexicalShouldClauses('food shelter', {
      words: {},
      splits: [],
      typoClauses: false,
      unknown: [],
      docs: {},
    }) as any[];
    expect(fuzzyClauses(kept)).toHaveLength(2);
    expect(fuzzyClauses(gated)).toHaveLength(0);
    const without = kept.filter((c) => fuzzyClauses(c).length === 0);
    // The name tier differs once a word rarity exists, so compare the tail:
    // everything from the recall clause on, without the typo clauses.
    const tail = (list: any[]) =>
      JSON.stringify(list.slice(list.findIndex((c) => c.multi_match)));
    expect(tail(gated)).toBe(tail(without));
  });

  const spelling = (text: string) => service.spellingOf(headers, text);

  it('corrects a word the tenant barely has to the word the index uses', async () => {
    docsByWord = { homless: 0, help: 900 };
    expect(await spelling('homless help')).toEqual({ homless: 'homeless' });
  });

  it('keeps a word that the Spanish index uses', async () => {
    docsByWord = { homless: 0 };
    await spelling('homless');
    expect(spellRequests.map((r) => r.index)).toEqual([
      'hybrid_search_resources_en,hybrid_search_resources_es',
      expect.stringMatching(/hybrid_search_resources_en$/),
    ]);
  });

  it('keeps a word that an organization of the tenant is named with', async () => {
    docsByWord = { homless: 0 };
    orgNameDocs = 1;
    expect(await spelling('homless')).toEqual({});
  });

  it('offers no word that the tenant does not have', async () => {
    docsByWord = { homless: 0 };
    tenantHasSuggestion = 0;
    expect(await spelling('homless')).toEqual({});
  });

  it('neither corrects nor caches on a partial spelling answer', async () => {
    docsByWord = { homless: 0 };
    spellPartial = true;
    expect(await spelling('homless')).toEqual({});
    expect(setManyCalls.flatMap((e) => Object.keys(e))).toEqual([]);
  });

  it('asks for no suggestion for a short word and corrects no common word', async () => {
    docsByWord = { food: 0, homless: 900 };
    expect(await spelling('food homless')).toEqual({});
    expect(spellRequests).toEqual([]);
  });

  it('probes again for a cached word that was never checked', async () => {
    docsByWord = { homless: 0 };
    cacheStore.set(wordRarityCacheKey('tenant-a', 'en', 'homless'), {
      idf: 1,
      docs: 0,
      split: null,
    });
    expect(await spelling('homless')).toEqual({ homless: 'homeless' });
  });

  it('does not cache a word when the suggester answers nothing', async () => {
    docsByWord = { homless: 0 };
    suggestions = undefined;
    expect(await spelling('homless')).toEqual({});
    expect(setManyCalls.flatMap((e) => Object.keys(e))).toEqual([]);
  });
});
