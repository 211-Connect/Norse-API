import { AsyncLocalStorage } from 'node:async_hooks';
import type { DocumentFactsReads } from './internal/ranking/document-facts-reads';
import {
  QueryDslQueryContainer,
  SearchResponse,
} from '@elastic/elasticsearch/lib/api/types';
import type { GateArgs, ListCut, PinnedGate } from './hybrid-search.service';
import type { ReachGeometry } from './internal/area/area-match';

export const MAIN_TAB = 0;

export class SharedRead<Request, Result> {
  private readonly requests = new Map<number, Request>();
  private readonly waiters = new Map<
    number,
    {
      resolve: (r: Result | PromiseLike<Result>) => void;
      reject: (e: unknown) => void;
    }
  >();
  private readonly settled = new Set<number>();
  /** The tab that comes last starts the run; a loss in it counts for all of them. */
  private readonly inScopeOfAll = AsyncLocalStorage.snapshot();

  constructor(
    private readonly tabCount: number,
    private readonly run: (
      requests: ReadonlyMap<number, Request>,
    ) => Promise<ReadonlyMap<number, Result | Promise<Result>>>,
  ) {}

  join(tab: number, request: Request): Promise<Result> | undefined {
    if (this.settled.has(tab)) return undefined;
    this.settled.add(tab);
    this.requests.set(tab, request);
    const result = new Promise<Result>((resolve, reject) =>
      this.waiters.set(tab, { resolve, reject }),
    );
    this.fire();
    return result;
  }

  skip(tab: number): void {
    if (this.settled.has(tab)) return;
    this.settled.add(tab);
    this.fire();
  }

  private fire(): void {
    if (this.settled.size < this.tabCount || this.waiters.size === 0) return;
    const waiters = [...this.waiters];
    this.waiters.clear();
    void this.inScopeOfAll(() => this.run(this.requests)).then(
      (results) => waiters.forEach(([tab, w]) => w.resolve(results.get(tab)!)),
      (error) => waiters.forEach(([, w]) => w.reject(error)),
    );
  }
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

export const extraFilters = (
  base: readonly QueryDslQueryContainer[],
  filters: readonly QueryDslQueryContainer[],
): QueryDslQueryContainer[] | null => {
  const sent = filters.map((f) => JSON.stringify(f));
  const inBase = base.map((f) => JSON.stringify(f));
  if (!inBase.every((f) => sent.includes(f))) return null;
  return filters.filter((_, i) => !inBase.includes(sent[i]));
};

export function widestTab<Request>(
  requests: ReadonlyMap<number, Request>,
  filtersOf: (request: Request) => readonly QueryDslQueryContainer[],
): [number, Request] {
  return [...requests].sort(
    ([, a], [, b]) => filtersOf(a).length - filtersOf(b).length,
  )[0];
}

export function splitByCanShare<Request>(
  requests: ReadonlyMap<number, Request>,
  filtersOf: (request: Request) => readonly QueryDslQueryContainer[],
  contextOf: (request: Request) => unknown,
): {
  base: Request;
  shared: Map<number, QueryDslQueryContainer[]>;
  unshared: number[];
} {
  const [, base] = widestTab(requests, filtersOf);
  const shared = new Map<number, QueryDslQueryContainer[]>();
  const unshared: number[] = [];
  for (const [tab, request] of requests) {
    const extra = same(contextOf(base), contextOf(request))
      ? extraFilters(filtersOf(base), filtersOf(request))
      : null;
    if (extra) shared.set(tab, extra);
    else unshared.push(tab);
  }
  return { base, shared, unshared };
}

export type OtherLocationsRequest = {
  index: string;
  preference: string;
  documentFacts: DocumentFactsReads;
  filters: QueryDslQueryContainer[];
  narrow?: QueryDslQueryContainer[];
  ids: string[];
  /** List searches: the service names whose other locations are read too. */
  names?: string[];
  coords: number[] | undefined;
  outlines?: ReachGeometry[];
};

export type EsOtherLocations = SearchResponse<unknown>;

export type OtherLocationsReply = {
  hits: EsOtherLocations['hits']['hits'];
  narrowed?: Set<string>;
};

export type BatchTab = { batch: TabBatch; tab: number };

/** The services of the whole list, once its search has decided them. Undefined: the scores did not decide. */
export class SharedCut {
  settle!: (cut: ListCut | undefined) => void;
  private readonly settled = new Promise<ListCut | undefined>(
    (resolve) => (this.settle = resolve),
  );

  read(): Promise<ListCut | undefined> {
    return this.settled;
  }
}

export class TabBatch {
  readonly cut = new SharedCut();
  readonly gate: SharedRead<GateArgs, PinnedGate>;
  readonly otherLocations: SharedRead<
    OtherLocationsRequest,
    OtherLocationsReply
  >;
  private readonly known = new Map<
    number,
    { ids: Set<string>; filters: string; matching: Set<string> }
  >();

  constructor(
    tabCount: number,
    gate: (
      requests: ReadonlyMap<number, GateArgs>,
    ) => Promise<Map<number, PinnedGate>>,
    otherLocations: (
      requests: ReadonlyMap<number, OtherLocationsRequest>,
    ) => Promise<Map<number, Promise<OtherLocationsReply>>>,
  ) {
    this.gate = new SharedRead(tabCount, gate);
    this.otherLocations = new SharedRead(tabCount, otherLocations);
  }

  async joinOtherLocations(
    tab: number,
    request: OtherLocationsRequest,
  ): Promise<OtherLocationsReply | undefined> {
    const reply = await this.otherLocations.join(tab, request);
    if (reply?.narrowed && request.narrow) {
      this.known.set(tab, {
        ids: new Set(request.ids),
        filters: JSON.stringify(request.narrow),
        matching: reply.narrowed,
      });
    }
    return reply;
  }

  narrowed(
    tab: number,
    ids: readonly string[],
    filters: QueryDslQueryContainer[],
  ): Set<string> | undefined {
    const known = this.known.get(tab);
    if (!known || known.filters !== JSON.stringify(filters)) return undefined;
    if (!ids.every((id) => known.ids.has(id))) return undefined;
    return new Set(ids.filter((id) => known.matching.has(id)));
  }

  done(tab: number): void {
    this.gate.skip(tab);
    this.otherLocations.skip(tab);
    if (tab === MAIN_TAB) this.cut.settle(undefined);
  }
}
