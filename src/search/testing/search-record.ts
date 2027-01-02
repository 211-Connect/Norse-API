import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { ConfigService } from '@nestjs/config';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { Test, TestingModule } from '@nestjs/testing';
import { register } from '@prometheus-io/client';
import { OrchestrationConfigService } from 'src/cms-config/orchestration-config.service';
import { TenantConfigService } from 'src/cms-config/tenant-config.service';
import { HeadersDto } from 'src/common/dto/headers.dto';
import { isMarkedNotStorable } from 'src/common/interceptors/cdn-cache-control.interceptor';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { MetricsService } from 'src/metrics/metrics.service';
import { RegionReachService, RegionService } from 'src/region/internal';
import { TaxonomyService } from 'src/taxonomy/taxonomy.service';
import { SearchClassificationClient } from 'src/v2/search/search-classification.client';
import { UnderstandingService } from 'src/v2/search/understanding/understanding.service';
import type { TownResolution } from 'src/v2/search/typed-town/detect';
import { TypedTownService } from 'src/v2/search/typed-town/typed-town.service';
import { V2AnswerCache } from 'src/v2/search/v2-answer-cache';
import { V2SearchService } from 'src/v2/search/v2-search.service';
import { HybridSearchService } from '../hybrid-search.service';
import { HybridSearchV1Service } from '../hybrid-search-v1.service';
import { SearchService } from '../search.service';
import { FakeDoc, FakeHybridIndex } from './fake-hybrid-index';
import { shouldRecordFixture } from './should-record-fixture';

export const headers = {
  'x-tenant-id': 'tenant-a',
  'accept-language': 'en',
} as HeadersDto;

export const FOOD = 'N-FOD-01';
export const HOUSING = 'N-HOU-02';
export const SPOKANE = {
  id: 'place:5367000',
  name: 'Spokane',
  state: 'WA',
  type: 'place',
  centroid: { lat: 47.66, lng: -117.43 },
} as const;
export const BROAD_STREET = {
  id: '',
  name: '400 Broad St, Spokane',
  state: 'WA',
  type: 'address',
  centroid: { lat: 47.65, lng: -117.41 },
} as const;
const SPOKANE_OUTLINE = {
  type: 'Polygon',
  coordinates: [
    [
      [-117.6, 47.5],
      [-117.2, 47.5],
      [-117.2, 47.8],
      [-117.6, 47.8],
      [-117.6, 47.5],
    ],
  ],
};

export const FOOD_SERVICES: FakeDoc[] = Array.from({ length: 8 }, (_, i) =>
  [0, 1].map((copy) => ({
    id: `food${i}-${copy}`,
    service: `food${i}`,
    closeness: 0.8 - 0.01 * i,
    word: i % 2 ? 3 : undefined,
    needs: {
      'N-FOD': 0.95,
      [FOOD]: 0.95,
      ...(i % 3 === 0 && { 'N-HOU': 0.9, [HOUSING]: 0.9 }),
    },
    facets: { languages: (i + copy) % 2 ? ['Spanish'] : ['English'] },
    org: `org${(i * 5) % 8}`,
    meters: 1000 + 10 * i + copy,
    ...(i < 3 && { topics: ['BD-1800'] }),
    ...(i === 2 && { card: ['E-VET-01'] }),
  })),
).flat();

const UNRELATED_SERVICES: FakeDoc[] = [0, 1, 2].map((i) => ({
  id: `unrelated${i}`,
  service: `unrelated${i}`,
  closeness: 0.2,
  word: 0.1,
}));

export const CRISIS_LINE: FakeDoc = {
  id: 'crisis-line',
  service: 'crisis-line',
  closeness: 0.7,
  word: 1,
  crisisP: 0.9,
  meters: 5000,
};
export const NAMED: FakeDoc = {
  id: 'harbor-house',
  service: 'harbor-house',
  closeness: 0.5,
  word: 5,
  needs: { [FOOD]: 0.9 },
  org: 'Harbor House',
  meters: 6000,
};
export const PINNED: FakeDoc = {
  id: 'pinned-by-tenant',
  service: 'pinned-by-tenant',
  closeness: 0.6,
  word: 6,
  needs: { [FOOD]: 0.9 },
  pinned: true,
  meters: 7000,
};

export const DOCS = [
  ...FOOD_SERVICES,
  ...UNRELATED_SERVICES,
  CRISIS_LINE,
  PINNED,
];
export const LEADER_DOCS = [...DOCS, NAMED];
export const UNSURE_MEANING_DOCS = DOCS.map((doc) => ({
  ...doc,
  closeness: 0.05,
}));
export const WEAK_DOCS = DOCS.map((doc) => ({
  ...doc,
  closeness: 0.05,
  word: 0.1,
}));

const guess = (needScore: number, emergency: number) => ({
  signals: {
    needs: { status: 'ok', scores: { [FOOD]: needScore } },
    emergency: { status: 'ok', score: emergency, floor_hit: false },
  },
  scores: { [FOOD]: needScore },
  modelVersion: 'mv-1',
  eligibility: { status: 'ok', codes: ['E-VET-01'] },
});
export const CLEAR = guess(0.99, 0.001);
export const DANGER = guess(0, 0.99);
export const NO_IDEA = guess(0.01, 0.001);
export const MAYBE_DANGER = guess(0.01, 0.6);

/** What the world outside the search answers, and which of its reads fail. */
export type Outside = {
  reads?: ReturnType<typeof guess>;
  docs?: FakeDoc[];
  /** What the text names; Spokane when absent. */
  town?: TownResolution;
  spelling?: Record<string, string>;
  down?: string[];
};

/** The name of a read that no metric counts. */
export const UNMEASURED = 'unmeasured';

type Wave = { operation: string; down?: true; request?: unknown }[];

/**
 * Every outside call takes one turn of the event loop, so the calls that start
 * together stand in one wave, in whatever order the code starts them.
 */
class Turns {
  private turn = 0;
  private ended = false;
  private readonly waves = new Map<number, Wave>();

  start(): void {
    const next = () => {
      this.turn += 1;
      if (!this.ended) setImmediate(next);
    };
    setImmediate(next);
  }

  stop(): void {
    this.ended = true;
  }

  async after<T>(answer: () => T): Promise<Awaited<T>> {
    await new Promise((resolve) => setImmediate(resolve));
    return await answer();
  }

  note(call: Wave[number]): void {
    this.waves.set(this.turn, [...(this.waves.get(this.turn) ?? []), call]);
  }

  record(): Wave[] {
    return [...this.waves.values()].map((wave) =>
      wave
        .map((call) => ({ call, text: JSON.stringify(call) }))
        .sort((a, b) => (a.text < b.text ? -1 : 1))
        .map(({ call }) => call),
    );
  }
}

export class World {
  readonly turns = new Turns();
  readonly saved = new Map<string, string>();
  readonly classified: unknown[][] = [];
  private operation: string | undefined;
  private readonly index: FakeHybridIndex;

  constructor(private readonly given: Outside) {
    this.index = new FakeHybridIndex(given.docs ?? DOCS);
  }

  private readonly cache = {
    getOrSet: (_key: string, read: () => unknown) => read(),
    getMany: (keys: string[]) =>
      this.turns.after(() =>
        keys.map((key) => {
          const value = this.saved.get(key);
          return value === undefined ? undefined : JSON.parse(value);
        }),
      ),
    setMany: (entries: Record<string, unknown>) =>
      this.turns.after(() => {
        for (const [key, value] of Object.entries(entries)) {
          this.saved.set(key, JSON.stringify(value));
        }
      }),
  };

  private readonly search = (sent: any) => {
    const request = structuredClone(sent);
    const operation = this.operation ?? UNMEASURED;
    const down = this.given.down?.includes(operation);
    this.turns.note({ operation, ...(down && { down: true }), request });
    return this.turns.after(async () => {
      if (down) throw new Error('Request timed out');
      const answer = await this.index.search(request);
      return request.aggs?.need_counts
        ? {
            ...answer,
            aggregations: {
              need_counts: { buckets: [{ key: HOUSING, doc_count: 3 }] },
              tenant_needs: { with_needs: { doc_count: 1 } },
            },
          }
        : answer;
    });
  };

  private metrics(): MetricsService {
    register.clear();
    const metrics = new MetricsService();
    const observe = metrics.observeDownstream.bind(metrics);
    jest
      .spyOn(metrics, 'observeDownstream')
      .mockImplementation((dependency, operation, run, outcome) =>
        observe(
          dependency,
          operation,
          () => {
            this.operation = operation;
            try {
              return run();
            } finally {
              this.operation = undefined;
            }
          },
          outcome,
        ),
      );
    return metrics;
  }

  async module(): Promise<TestingModule> {
    const { turns, given } = this;
    const metrics = this.metrics();
    const settings: Record<string, string> = {
      EMBEDDING_BASE_URL: 'https://embed.example',
      EMBEDDING_MODEL: 'model-x',
      RUNPOD_API_KEY: 'key',
    };
    const regionSummaries = async () => [SPOKANE];
    const outline = async () => SPOKANE_OUTLINE;
    const module = await Test.createTestingModule({
      providers: [
        HybridSearchService,
        HybridSearchV1Service,
        SearchService,
        V2SearchService,
        UnderstandingService,
        V2AnswerCache,
        {
          provide: ElasticsearchService,
          useValue: {
            search: this.search,
            count: () => turns.after(() => ({ count: 1 })),
            indices: { existsAlias: () => turns.after(() => false) },
          },
        },
        {
          provide: ConfigService,
          useValue: { get: (key: string) => settings[key] },
        },
        {
          provide: TenantConfigService,
          useValue: {
            getFacets: () =>
              turns.after(() => [{ facet: 'languages', name: 'Languages' }]),
            getSearchConfig: () => turns.after(() => ({})),
          },
        },
        { provide: OrchestrationConfigService, useValue: {} },
        { provide: RequestCacheService, useValue: this.cache },
        { provide: MetricsService, useValue: metrics },
        {
          provide: RegionService,
          useValue: { getSummaries: regionSummaries },
        },
        {
          provide: RegionReachService,
          useValue: { outline, core: outline, reach: outline },
        },
        {
          provide: SearchClassificationClient,
          useValue: {
            classify: (...args: unknown[]) => {
              this.classified.push(args);
              return turns.after(() => given.reads ?? CLEAR);
            },
          },
        },
        {
          provide: TaxonomyService,
          useValue: { namesOfCodes: () => turns.after(() => []) },
        },
        {
          provide: TypedTownService,
          useValue: {
            tenantPlaces: () =>
              turns.after(() => ({ states: ['WA'], cityDocs: new Map() })),
            begin: () => ({
              quick: Promise.resolve([]),
              places: Promise.resolve([]),
              outcome: turns.after(
                () =>
                  given.town ?? {
                    kind: 'apply',
                    region: SPOKANE,
                    matched_text: 'spokane',
                  },
              ),
            }),
          },
        },
      ],
    }).compile();
    module.useLogger(false);
    const hybrid = module.get(HybridSearchService);
    jest
      .spyOn(hybrid, 'embedQuery')
      .mockImplementation(() => turns.after(() => [1]));
    jest
      .spyOn(hybrid, 'spellingOf')
      .mockImplementation(() => turns.after(() => given.spelling ?? {}));
    jest.spyOn(hybrid as any, 'getWordRarity').mockImplementation(() =>
      turns.after(() => ({
        words: {},
        splits: [],
        typoClauses: false,
        unknown: [],
        docs: {},
      })),
    );
    return module;
  }
}

/** Everything one call of a search asks, answers and stores. */
export const recordCall = async (
  outside: Outside,
  call: (module: TestingModule) => Promise<unknown>,
  saved: ReadonlyMap<string, string> = new Map(),
) => {
  const world = new World(outside);
  saved.forEach((value, key) => world.saved.set(key, value));
  const module = await world.module();
  world.turns.start();
  const answer: any = await call(module).catch((error: Error) => ({
    error: `${error.name}: ${error.message}`,
  }));
  await new Promise((resolve) => setTimeout(resolve, 5));
  world.turns.stop();
  return {
    answer,
    storable: !isMarkedNotStorable(answer),
    saved: Object.fromEntries(world.saved),
    classified: world.classified,
    waves: world.turns.record(),
  };
};

export type SearchRecord = Awaited<ReturnType<typeof recordCall>>;

const oneLinePerCall = ({ waves, ...rest }: SearchRecord): string => {
  const calls = waves.map(
    (wave) => `[\n${wave.map((call) => JSON.stringify(call)).join(',\n')}\n]`,
  );
  const fields = Object.entries(rest).map(
    ([key, value]) => `"${key}": ${JSON.stringify(value)}`,
  );
  return `{\n${fields.join(',\n')},\n"waves": [${calls.join(', ')}]\n}\n`;
};

export const checkRecord = (
  folder: string,
  name: string,
  actual: SearchRecord,
) => {
  const file = join(folder, `${name.replace(/\W+/g, '-')}.json`);
  if (shouldRecordFixture()) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(file, oneLinePerCall(actual));
  }
  expect(JSON.parse(JSON.stringify(actual))).toEqual(
    JSON.parse(readFileSync(file, 'utf8')),
  );
};
