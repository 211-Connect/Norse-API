import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import {
  HybridSearchService,
  buildNeedBlockSort,
  buildMatchedNeedsField,
  NEED_BLOCK_SCRIPT,
  MATCHED_NEEDS_SCRIPT,
} from './hybrid-search.service';
import { SearchUtilsService } from './search-utils.service';
import { TenantConfigService } from '../cms-config/tenant-config.service';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { createMetricsServiceMock } from 'src/metrics/testing/metrics-service.mock';
import { MetricsService } from 'src/metrics/metrics.service';

const headers = { 'x-tenant-id': 'tenant-a', 'accept-language': 'en' } as any;

const mainResponse = {
  took: 5,
  timed_out: false,
  _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
  hits: {
    total: { value: 7, relation: 'eq' },
    hits: [],
  },
  aggregations: {},
};

const runPainless = (
  sort: any,
  needs: string[],
  weights: Record<string, number>,
): number => {
  const { source, params } = sort._script.script;
  const js = source
    .replace(/new ArrayList\(\)/g, '[]')
    .replace(/for \(def (\w+) : ([\w.]+)\)/g, 'for (const $1 of $2)')
    .replace(/\bdef\b/g, 'let')
    .replace(/\.size\(\)/g, '.length')
    .replace(/\.add\(/g, '.push(')
    .replace(/\.contains\(/g, '.includes(')
    .replace(/v instanceof Number/g, "typeof v === 'number'")
    .replace(/\(\(Number\) v\)\.doubleValue\(\)/g, 'v');
  const doc = { containsKey: () => true, sune_needs: needs };
  const _source = {
    sune_need_weights: {
      get: (c: string) => weights[c],
    },
  };
  return new Function('doc', 'params', js)(doc, { ...params, _source });
};

describe('need block sort counts strong tags only', () => {
  const picked = ['N-FOD', 'N-HOU'];
  const block = (weights: Record<string, number>) =>
    runPainless(buildNeedBlockSort(picked), Object.keys(weights), weights);

  it('ranks both-strong above strong Food + weak Housing, then none', () => {
    const x = block({ 'N-FOD': 0.95, 'N-HOU': 0.4 });
    const y = block({ 'N-FOD': 0.95, 'N-HOU': 0.9 });
    const weakOnly = block({ 'N-FOD': 0.89, 'N-HOU': 0.4 });
    expect(y).toBeGreaterThan(x);
    expect(x).toBeGreaterThan(weakOnly);
    expect(weakOnly).toBe(block({}));
  });
});

describe('HybridSearchService - need blocks and counts (ISS-2499)', () => {
  let service: HybridSearchService;
  let requests: any[];
  let countMode: 'ok' | 'throw' | 'timeout' | 'shard' | 'noaggs' | 'notenant';
  let searchConfig: Record<string, unknown>;
  let mainHits: any[];
  let mainTotal: unknown;
  let tenantNeedDocs: number;

  beforeEach(async () => {
    requests = [];
    countMode = 'ok';
    tenantNeedDocs = 50;
    searchConfig = {};
    mainHits = [];
    mainTotal = { value: 7, relation: 'eq' };
    const esSearch = jest.fn((req: any) => {
      if (req.index === 'hybrid_taxonomies') {
        return Promise.resolve({ hits: { hits: [] } });
      }
      requests.push(req);
      if (req.aggs?.need_counts) {
        if (countMode === 'throw') return Promise.reject(new Error('es down'));
        if (countMode === 'noaggs')
          return Promise.resolve({ ...mainResponse, aggregations: undefined });
        return Promise.resolve({
          ...mainResponse,
          ...(countMode === 'timeout' && { timed_out: true }),
          ...(countMode === 'shard' && {
            _shards: { total: 2, successful: 1, skipped: 0, failed: 1 },
          }),
          aggregations: {
            ...(countMode !== 'notenant' && {
              tenant_needs: { with_needs: { doc_count: tenantNeedDocs } },
            }),
            need_counts: {
              buckets: [
                { key: 'N-FOD-01', doc_count: 4 },
                { key: 'N-FOD', doc_count: 6 },
              ],
            },
          },
        });
      }
      return Promise.resolve({
        ...mainResponse,
        hits: { total: mainTotal, hits: mainHits },
      });
    });
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HybridSearchService,
        {
          provide: ElasticsearchService,
          useValue: {
            search: esSearch,
            count: jest.fn(),
            // No per-tenant hybrid alias: searches read the shared name.
            indices: { existsAlias: jest.fn().mockResolvedValue(false) },
          },
        },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        {
          provide: TenantConfigService,
          useValue: {
            getFacets: jest.fn().mockResolvedValue([]),
            getSearchConfig: jest
              .fn()
              .mockImplementation(async () => searchConfig),
          },
        },
        {
          provide: RequestCacheService,
          useValue: { getOrSet: jest.fn((_k: any, f: any) => f()) },
        },
        { provide: MetricsService, useValue: createMetricsServiceMock() },
      ],
    }).compile();
    service = module.get(HybridSearchService);
    jest.spyOn(service, 'embedQuery').mockResolvedValue([0.1, 0.2, 0.3, 0.4]);
  });

  const baseQuery = {
    query: 'food',
    page: 1,
    limit: 25,
    filters: {},
    distance: 0,
    taxonomy: [] as string[],
  } as any;

  const run = (extra: Record<string, unknown> = {}) =>
    service.searchHybrid({ headers, query: baseQuery, ...extra } as any);
  const mainRequest = () => requests.find((r) => !r.aggs?.need_counts);
  const countRequest = () => requests.find((r) => r.aggs?.need_counts);
  const filtersOf = (req: any) =>
    (req.query.function_score ? req.query.function_score.query : req.query).bool
      .filter;
  const needsClause = (req: any) =>
    JSON.stringify(filtersOf(req)).includes('sune_needs');

  it('selectedNeeds never filter: no clause mentions sune_needs', async () => {
    await run({ selectedNeeds: ['N-FOD-01', 'N-HOU'] });
    expect(JSON.stringify(mainRequest().query)).not.toContain('sune_needs');
  });

  it('sort[0] is the need block sort', async () => {
    await run({ selectedNeeds: ['A', 'B'] });
    const first = mainRequest().sort[0];
    expect(first).toEqual(buildNeedBlockSort(['A', 'B']));
    expect(first._script.type).toBe('number');
    expect(first._script.order).toBe('desc');
    expect(first._script.script.params.codes).toEqual(['A', 'B']);
  });

  it('removes duplicate codes', async () => {
    await run({ selectedNeeds: ['A', 'A', 'B'] });
    expect(mainRequest().sort[0]._script.script.params.codes).toEqual([
      'A',
      'B',
    ]);
  });

  it('blocks lead the pinned and priority tiers in top mode', async () => {
    searchConfig = { pinned_resources_mode: 'top' };
    await run({ selectedNeeds: ['A', 'B'] });
    const sort = mainRequest().sort;
    expect(sort[0]).toEqual(buildNeedBlockSort(['A', 'B']));
    expect(sort[1]).toEqual({ pinned: 'desc' });
    expect(sort[2]).toEqual({ priority: 'desc' });
  });

  it('sort=distance with coords: no block tier, strict geo distance leads (decisions 2026-11-19)', async () => {
    const coords = [-76.6122, 39.2904];
    await run({
      query: { ...baseQuery, sort: 'distance', coords },
      selectedNeeds: ['A'],
    });
    const sort = mainRequest().sort;
    expect(JSON.stringify(sort)).not.toContain('_script');
    expect(sort[0]).toEqual(SearchUtilsService.getGeoDistanceSort(coords));
  });

  it('no selectedNeeds or an empty list: query and sort equal the no-option request', async () => {
    searchConfig = { pinned_resources_mode: 'top' };
    await run();
    const a = mainRequest();
    requests = [];
    await run({ selectedNeeds: [] });
    expect(mainRequest().query).toEqual(a.query);
    expect(mainRequest().sort).toEqual(a.sort);
    expect(JSON.stringify(a.sort)).not.toContain('_script');
  });

  it('the count request has no script sort and no needs clause', async () => {
    await run({ selectedNeeds: ['A'], countCodes: ['A'] });
    const c = countRequest();
    expect(c.sort).toBeUndefined();
    expect(JSON.stringify(c)).not.toContain('_script');
    expect(needsClause(c)).toBe(false);
  });

  it('the request is identical to v1 when no v2 option is set', async () => {
    await run();
    const a = mainRequest();
    requests = [];
    await run({ selectedNeeds: [], countCodes: [] });
    expect(mainRequest()).toEqual(a);
    expect(requests).toHaveLength(1);
  });

  it('counts: terms aggregation limited to the codes, same filters, no needs clause', async () => {
    const res: any = await run({
      selectedNeeds: ['N-HOU'],
      countCodes: ['N-FOD', 'N-FOD-01', 'N-HOU'],
    });
    const c = countRequest();
    expect(c.size).toBe(0);
    expect(c.aggs.need_counts.terms.field).toBe('sune_needs');
    expect(c.aggs.need_counts.terms.include).toEqual([
      'N-FOD',
      'N-FOD-01',
      'N-HOU',
    ]);
    expect(needsClause(c)).toBe(false);
    // the same tenant filter as the results
    expect(JSON.stringify(filtersOf(c))).toContain('tenant-a');
    expect(res.needCounts['N-FOD-01']).toBe(4);
  });

  it('counts: writes 0 for every requested code the aggregation omits', async () => {
    const res: any = await run({ countCodes: ['N-FOD', 'N-FOD-01', 'N-HOU'] });
    expect(res.needCounts).toEqual({ 'N-FOD': 6, 'N-FOD-01': 4, 'N-HOU': 0 });
  });

  it('counts: with nullCountsWithoutNeedTags, asks the tenant-wide number of docs with sune_needs, ignoring the search filters', async () => {
    await run({ countCodes: ['N-FOD'], nullCountsWithoutNeedTags: true });
    const g = countRequest().aggs.tenant_needs;
    expect(g.global).toEqual({});
    expect(JSON.stringify(g.aggs.with_needs.filter)).toContain('tenant-a');
    expect(JSON.stringify(g.aggs.with_needs.filter)).toContain('sune_needs');
  });

  it.each(['throw', 'timeout', 'shard', 'noaggs', 'notenant'] as const)(
    'counts: %s is a failed read with nullCountsWithoutNeedTags, never a zero; without it nothing new',
    async (mode) => {
      countMode = mode;
      const on: any = await run({
        countCodes: ['N-FOD'],
        nullCountsWithoutNeedTags: true,
      });
      expect(on).not.toHaveProperty('needCounts');
      expect(on.needCountsFailed).toBe(true);
      const off: any = await run({ countCodes: ['N-FOD'] });
      expect(off).not.toHaveProperty('needCountsFailed');
      expect('needCounts' in off).toBe(mode !== 'throw');
    },
  );

  it('counts: a tenant with no need tags is not a failed read', async () => {
    tenantNeedDocs = 0;
    const res: any = await run({
      countCodes: ['N-FOD'],
      nullCountsWithoutNeedTags: true,
    });
    expect(res).not.toHaveProperty('needCounts');
    expect(res).not.toHaveProperty('needCountsFailed');
  });

  it('counts: without nullCountsWithoutNeedTags, the count request has no tenant_needs agg', async () => {
    await run({ countCodes: ['N-FOD'] });
    expect(Object.keys(countRequest().aggs)).toEqual(['need_counts']);
  });

  it('counts: with the option, a tenant index with 0 docs holding sune_needs leaves needCounts out (not counted)', async () => {
    tenantNeedDocs = 0;
    const res: any = await run({
      countCodes: ['N-FOD', 'N-HOU'],
      nullCountsWithoutNeedTags: true,
    });
    expect('needCounts' in res).toBe(false);
  });

  it('counts: without the option, 0 docs holding sune_needs still counts (as before)', async () => {
    tenantNeedDocs = 0;
    const res: any = await run({ countCodes: ['N-FOD', 'N-HOU'] });
    expect(res.needCounts).toEqual({ 'N-FOD': 6, 'N-HOU': 0 });
  });

  it('counts: not requested means no count request and no needCounts', async () => {
    const res: any = await run();
    expect(countRequest()).toBeUndefined();
    expect('needCounts' in res).toBe(false);
  });

  it('counts: a failed count request leaves needCounts out (not counted)', async () => {
    countMode = 'throw';
    const res: any = await run({ countCodes: ['N-FOD'] });
    expect('needCounts' in res).toBe(false);
    expect(res.search.hits.total.value).toBe(7);
  });

  describe('matched_needs per hit', () => {
    const hit = (id: string, fields?: any, sort?: number[]) => ({
      _index: 'i',
      _id: id,
      _score: 1,
      _source: { name: id, sune_needs: ['SECRET'] },
      ...(fields ? { fields } : {}),
      ...(sort ? { sort } : {}),
    });

    it('requests a script field built from the same match rule as the sort', async () => {
      await run({ selectedNeeds: ['A', 'B'] });
      const sf = mainRequest().script_fields.matched_needs;
      expect(sf).toEqual(buildMatchedNeedsField(['A', 'B']));
      expect(sf.script.params.codes).toEqual(['A', 'B']);
      expect(sf.script.params.labelMin).toBe(0.9);
      expect(MATCHED_NEEDS_SCRIPT).toContain("params['_source']");
      expect(MATCHED_NEEDS_SCRIPT).toContain('sune_need_weights');
      expect(MATCHED_NEEDS_SCRIPT).toContain('params.labelMin');
      expect(MATCHED_NEEDS_SCRIPT).toContain('v instanceof Number');
      // one rule, one place: both scripts start with the same match fragment
      const matchPart = NEED_BLOCK_SCRIPT.split(' return ')[0];
      expect(buildNeedBlockSort(['A'])).toMatchObject({
        _script: {
          script: { params: { labelMin: sf.script.params.labelMin } },
        },
      });
      expect(MATCHED_NEEDS_SCRIPT.startsWith(matchPart)).toBe(true);
      // PR #285 (ISS-2754): SUNE fields stay out of _source; the script reads doc values.
      expect(mainRequest()._source).toEqual({
        excludes: [
          'embedding',
          'service_area',
          'taxonomies.use_references',
          'taxonomies.see_also_references',
          'sune_needs',
          'sune_need_weights',
          'sune_urgency_weights',
          'sune_scorecard_version',
          'crisis_*',
          'elig_*',
        ],
      });
    });

    it('no script field when no needs are sent', async () => {
      await run();
      expect(mainRequest().script_fields).toBeUndefined();
      await run({ selectedNeeds: [] });
      expect(mainRequest().script_fields).toBeUndefined();
    });

    it('hits carry matched_needs: both, one, none, in sent order', async () => {
      mainHits = [
        hit('a', { matched_needs: ['A', 'B'] }, [2, 5]),
        hit('b', { matched_needs: ['B'] }, [1, 4]),
        hit('c', { matched_needs: [] }, [0, 3]),
        hit('d', undefined, [0, 2]),
      ];
      const res: any = await run({ selectedNeeds: ['A', 'B'] });
      const hs = res.search.hits.hits;
      expect(hs.map((h: any) => h.matched_needs)).toEqual([
        ['A', 'B'],
        ['B'],
        [],
        [],
      ]);
    });

    it('does not return the block number or tag fields', async () => {
      mainHits = [hit('a', { matched_needs: ['A'] }, [2, 5])];
      const res: any = await run({ selectedNeeds: ['A'] });
      const h = res.search.hits.hits[0];
      expect(h.sort).toEqual([5]);
      expect(h.fields).toBeUndefined();
      expect('needs_block' in h).toBe(false);
      // PR #285 strip and matched_needs on the same hit (ISS-2754)
      expect(h.matched_needs).toEqual(['A']);
      expect(Object.keys(h._source).some((k) => k.startsWith('sune_'))).toBe(
        false,
      );
    });

    it('matched_needs is absent when no needs were sent (v1 shape)', async () => {
      mainHits = [hit('a', undefined, [5])];
      const res: any = await run();
      const h = res.search.hits.hits[0];
      expect('matched_needs' in h).toBe(false);
      expect(h.sort).toEqual([5]);
    });
  });

  // ISS-2612: a v2 taxonomy page with no text. The hard scope matches each code
  // and its child codes, in the results filter and in the count filter; needs
  // only sort; no embedding.
  const childScope = (code: string) => ({
    nested: {
      path: 'taxonomies',
      query: {
        bool: {
          should: [
            { term: { 'taxonomies.code': code } },
            { prefix: { 'taxonomies.code': `${code}.` } },
            { prefix: { 'taxonomies.code': `${code}-` } },
          ],
          minimum_should_match: 1,
        },
      },
    },
  });

  it('v2 browse with taxonomy and needs: child-code scope filters results and counts, needs only sort', async () => {
    const embed = jest.spyOn(service, 'embedQuery');
    await run({
      query: { ...baseQuery, query: '', taxonomy: ['BD-1800'] },
      rankingVersion: 'v2',
      selectedNeeds: ['N-FOD-01'],
      countCodes: ['N-FOD-01'],
    });
    const scope = childScope('BD-1800');
    expect(embed).not.toHaveBeenCalled();
    expect(filtersOf(mainRequest())).toContainEqual(scope);
    expect(filtersOf(countRequest())).toContainEqual(scope);
    expect(mainRequest().sort[0]).toEqual(buildNeedBlockSort(['N-FOD-01']));
    expect(needsClause(mainRequest())).toBe(false);
  });

  it('v2 several codes: one nested clause, the code clauses are OR-ed, boundary is "." or "-" (never BD-18000)', async () => {
    await run({
      query: { ...baseQuery, query: '', taxonomy: ['BD-1800', 'LR-8000.0500'] },
      rankingVersion: 'v2',
    });
    const scope = filtersOf(mainRequest()).find(
      (f: any) => f.nested?.query?.bool?.should,
    );
    const should = scope.nested.query.bool.should;
    expect(should).toHaveLength(6);
    expect(scope.nested.query.bool.minimum_should_match).toBe(1);
    const prefixes = should
      .filter((c: any) => c.prefix)
      .map((c: any) => c.prefix['taxonomies.code']);
    expect(prefixes).toEqual([
      'BD-1800.',
      'BD-1800-',
      'LR-8000.0500.',
      'LR-8000.0500-',
    ]);
    // "BD-18000" starts with neither "BD-1800." nor "BD-1800-".
    expect(prefixes.some((p: string) => 'BD-18000'.startsWith(p))).toBe(false);
  });

  it('v1 hybrid (no rankingVersion) keeps the exact terms scope', async () => {
    await run({
      query: { ...baseQuery, query: '', taxonomy: ['BD-1800.2000'] },
    });
    const exact = {
      nested: {
        path: 'taxonomies',
        query: { terms: { 'taxonomies.code': ['BD-1800.2000'] } },
      },
    };
    expect(filtersOf(mainRequest())).toContainEqual(exact);
    expect(filtersOf(countRequest() ?? mainRequest())).toContainEqual(exact);
  });

  describe('unreadable hits.total (audit C3)', () => {
    let warn: jest.SpyInstance;
    beforeEach(() => {
      warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
    });
    afterEach(() => warn.mockRestore());
    const totalWarns = () =>
      warn.mock.calls.filter((c) => String(c[0]).includes('hits.total'));

    it.each([[undefined], ['secret text']])(
      'v2 with an unreadable total (%s): totalCounted false, total 0, one warn with the type only',
      async (bad) => {
        mainTotal = bad;
        const res = await run({ rankingVersion: 'v2' });
        expect(res.totalCounted).toBe(false);
        expect(res.search.hits.total).toEqual({ value: 0, relation: 'eq' });
        expect(totalWarns()).toHaveLength(1);
        const line = String(totalWarns()[0][0]);
        expect(line).toContain(typeof bad);
        expect(line).not.toContain('secret text');
      },
    );

    it('v1 with an unreadable total: same total 0, no totalCounted key, no warn', async () => {
      mainTotal = 'secret text';
      const res = await run();
      expect('totalCounted' in res).toBe(false);
      expect(res.search.hits.total).toEqual({ value: 0, relation: 'eq' });
      expect(totalWarns()).toHaveLength(0);
    });

    it.each([[{ value: 7, relation: 'eq' }], [7]])(
      'v2 with a readable total (%j): value 7, no totalCounted key, no warn',
      async (good) => {
        mainTotal = good;
        const res = await run({ rankingVersion: 'v2' });
        expect('totalCounted' in res).toBe(false);
        expect(res.search.hits.total).toEqual({ value: 7, relation: 'eq' });
        expect(totalWarns()).toHaveLength(0);
      },
    );
  });
});
