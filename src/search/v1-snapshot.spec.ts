import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { RegionReachService, RegionService } from 'src/region/internal';
import { MetricsService } from 'src/metrics/metrics.service';
import { createMetricsServiceMock } from 'src/metrics/testing/metrics-service.mock';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { TenantConfigService } from '../cms-config/tenant-config.service';
import { OrchestrationConfigService } from '../cms-config/orchestration-config.service';
import { SearchService } from './search.service';
import { HybridSearchService } from './hybrid-search.service';
import { HybridSearchV1Service } from './hybrid-search-v1.service';
import { v1Of } from './testing/v1-of';
import { shouldRecordFixture } from './testing/should-record-fixture';

const headers = { 'x-tenant-id': 'tenant-a', 'accept-language': 'en' } as any;

const ALLOWED_DIFF_EXCLUDES = ['crisis_*', 'elig_*'];
const ALLOWED_DIFF_KEY = /^(crisis_|elig_)/;

const stripPrivateKeys = (source: unknown): unknown =>
  source && typeof source === 'object' && !Array.isArray(source)
    ? Object.fromEntries(
        Object.entries(source).filter(([k]) => !ALLOWED_DIFF_KEY.test(k)),
      )
    : source;

const normalize = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value
      .filter((v) => !ALLOWED_DIFF_EXCLUDES.includes(v as string))
      .map(normalize);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        normalize(k === '_source' ? stripPrivateKeys(v) : v),
      ]),
    );
  }
  return value;
};

const sourceFor = (id: string) => ({
  service_id: id,
  name: `Service ${id}`,
  description: 'Food shelf',
  sune_needs: ['N-FOD-01'],
  sune_need_weights: { 'N-FOD-01': 0.9 },
  sune_urgency_weights: { 'N-FOD-01': 0.5 },
  sune_scorecard_version: 'v1',
  elig_status: 'labelled',
  elig_restrictions: ['E-VET-01'],
  elig_version: 'v1',
  crisis_service: true,
  crisis_p: 0.9,
  crisis_version: 'v1',
  facets: {},
  facets_en: {},
});

const excludesOf = (req: any): string[] => {
  const src = req._source;
  if (Array.isArray(src)) return [];
  return req._source_excludes ?? src?.excludes ?? src?.exclude ?? [];
};

const matches = (pattern: string, path: string) =>
  pattern.endsWith('*')
    ? path.startsWith(pattern.slice(0, -1))
    : path === pattern;

const applyExcludes = (
  value: unknown,
  excludes: string[],
  prefix = '',
): any => {
  if (Array.isArray(value)) {
    return value.map((v) => applyExcludes(v, excludes, prefix));
  }
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([field]) => !excludes.some((p) => matches(p, prefix + field)))
      .map(([field, v]) => [
        field,
        applyExcludes(v, excludes, `${prefix}${field}.`),
      ]),
  );
};

const taxonomyResponse = {
  hits: {
    hits: [
      { _id: 't1', _score: 0.9, _source: { code: 'BH-1800', name: 'Housing' } },
    ],
  },
};

const snapshotPath = (name: string) =>
  join(__dirname, '__fixtures__', `v1-snapshot-${name}.json`);

const checkSnapshot = (name: string, actual: unknown) => {
  const file = snapshotPath(name);
  const json = JSON.parse(JSON.stringify(normalize(actual)));
  if (shouldRecordFixture()) {
    writeFileSync(file, JSON.stringify(json, null, 2) + '\n');
  }
  expect(json).toEqual(JSON.parse(readFileSync(file, 'utf8')));
};

describe('v1 search snapshot (ES request and response body)', () => {
  let requests: any[];
  let esSearch: jest.Mock;

  const stubEs = () => {
    requests = [];
    esSearch = jest.fn((req: any) => {
      if (req.index === 'hybrid_taxonomies') {
        return Promise.resolve(taxonomyResponse);
      }
      requests.push(req);
      const excludes = excludesOf(req);
      return Promise.resolve({
        took: 5,
        timed_out: false,
        _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
        hits: {
          total: { value: 2, relation: 'eq' },
          hits: ['a', 'b'].map((id, i) => ({
            _index: 'resources',
            _id: id,
            _score: 10 - i,
            sort: [10 - i, i],
            _source: applyExcludes(sourceFor(id), excludes),
          })),
        },
        aggregations: {},
      });
    });
  };

  const query = {
    query: 'food shelf',
    query_type: 'text',
    page: 1,
    limit: 25,
    filters: {},
    taxonomy: [] as string[],
    coords: [-93.1, 44.9],
    distance: 25,
    sort: 'relevance',
  } as any;

  it('classic v1', async () => {
    stubEs();
    const module = await Test.createTestingModule({
      providers: [
        SearchService,
        { provide: ElasticsearchService, useValue: { search: esSearch } },
        {
          provide: TenantConfigService,
          useValue: {
            getFacets: jest.fn().mockResolvedValue([]),
            getSearchConfig: jest.fn().mockResolvedValue({}),
          },
        },
        {
          provide: OrchestrationConfigService,
          useValue: {
            getCustomAttributesByTenantId: jest.fn().mockResolvedValue([]),
          },
        },
        { provide: HybridSearchV1Service, useValue: { search: jest.fn() } },
        { provide: MetricsService, useValue: createMetricsServiceMock() },
        {
          provide: RegionService,
          useValue: { getSummaries: jest.fn(async () => []) },
        },
        {
          provide: RegionReachService,
          useValue: { reachOf: jest.fn(async () => null) },
        },
      ],
    }).compile();
    const service = module.get(SearchService);

    const response = await service.searchResources({ headers, query });

    checkSnapshot('classic', { requests, response });
  });

  const runHybrid = async (name: string, extra: Record<string, unknown>) => {
    stubEs();
    const module = await Test.createTestingModule({
      providers: [
        HybridSearchService,
        {
          provide: ElasticsearchService,
          useValue: {
            search: esSearch,
            count: jest.fn(),
            indices: { existsAlias: jest.fn().mockResolvedValue(false) },
          },
        },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'EMBEDDING_BASE_URL') return 'https://embed.example';
              if (key === 'EMBEDDING_MODEL') return 'model-x';
              if (key === 'RUNPOD_API_KEY') return 'key';
              if (key === 'NEED_BOOST_ENABLED') return 'false';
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
              Promise.resolve(keys.map(() => undefined)),
            ),
            setMany: jest.fn().mockResolvedValue(undefined),
            deleteMany: jest.fn().mockResolvedValue(undefined),
          },
        },
        { provide: MetricsService, useValue: createMetricsServiceMock() },
      ],
    }).compile();
    const service = module.get(HybridSearchService);
    jest.spyOn(service, 'embedQuery').mockResolvedValue([0.1, 0.2, 0.3, 0.4]);

    const response = await v1Of(service).search({
      headers,
      query,
      ...extra,
    } as any);

    checkSnapshot(name, { requests, response });
  };

  it('hybrid v1', () => runHybrid('hybrid', {}));

  it('hybrid v1 with group_by=service', () =>
    runHybrid('hybrid-group-by-service', { groupBy: 'service' }));
});
