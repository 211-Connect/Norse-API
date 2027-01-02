import { AsyncLocalStorage } from 'node:async_hooks';
import type { DocumentFactsReads } from './internal/ranking/document-facts-reads';
import {
  QueryDslQueryContainer,
  SearchResponse,
} from '@elastic/elasticsearch/lib/api/types';
import type { GateArgs, ListCut, PinnedGate } from './hybrid-search.service';
import type { ReachGeometry } from './internal/area/area-match';

export const MAIN_SEAT = 0;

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
  /** The seat that comes last starts the run; a loss in it counts for all of them. */
  private readonly inScopeOfAll = AsyncLocalStorage.snapshot();

  constructor(
    private readonly seatCount: number,
    private readonly run: (
      requests: ReadonlyMap<number, Request>,
    ) => Promise<ReadonlyMap<number, Result | Promise<Result>>>,
  ) {}

  join(seat: number, request: Request): Promise<Result> | undefined {
    if (this.settled.has(seat)) return undefined;
    this.settled.add(seat);
    this.requests.set(seat, request);
    const result = new Promise<Result>((resolve, reject) =>
      this.waiters.set(seat, { resolve, reject }),
    );
    this.fire();
    return result;
  }

  skip(seat: number): void {
    if (this.settled.has(seat)) return;
    this.settled.add(seat);
    this.fire();
  }

  private fire(): void {
    if (this.settled.size < this.seatCount || this.waiters.size === 0) return;
    const waiters = [...this.waiters];
    this.waiters.clear();
    void this.inScopeOfAll(() => this.run(this.requests)).then(
      (results) =>
        waiters.forEach(([seat, w]) => w.resolve(results.get(seat)!)),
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

export function widestSeat<Request>(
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
  const [, base] = widestSeat(requests, filtersOf);
  const shared = new Map<number, QueryDslQueryContainer[]>();
  const unshared: number[] = [];
  for (const [seat, request] of requests) {
    const extra = same(contextOf(base), contextOf(request))
      ? extraFilters(filtersOf(base), filtersOf(request))
      : null;
    if (extra) shared.set(seat, extra);
    else unshared.push(seat);
  }
  return { base, shared, unshared };
}

export type LocationsRequest = {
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

export type EsLocations = SearchResponse<unknown>;

export type LocationsReply = {
  hits: EsLocations['hits']['hits'];
  narrowed?: Set<string>;
};

export type BatchSeat = { batch: TabBatch; seat: number };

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
  readonly locations: SharedRead<LocationsRequest, LocationsReply>;
  private readonly known = new Map<
    number,
    { ids: Set<string>; filters: string; matching: Set<string> }
  >();

  constructor(
    seatCount: number,
    gate: (
      requests: ReadonlyMap<number, GateArgs>,
    ) => Promise<Map<number, PinnedGate>>,
    locations: (
      requests: ReadonlyMap<number, LocationsRequest>,
    ) => Promise<Map<number, Promise<LocationsReply>>>,
  ) {
    this.gate = new SharedRead(seatCount, gate);
    this.locations = new SharedRead(seatCount, locations);
  }

  async joinLocations(
    seat: number,
    request: LocationsRequest,
  ): Promise<LocationsReply | undefined> {
    const reply = await this.locations.join(seat, request);
    if (reply?.narrowed && request.narrow) {
      this.known.set(seat, {
        ids: new Set(request.ids),
        filters: JSON.stringify(request.narrow),
        matching: reply.narrowed,
      });
    }
    return reply;
  }

  narrowed(
    seat: number,
    ids: readonly string[],
    filters: QueryDslQueryContainer[],
  ): Set<string> | undefined {
    const known = this.known.get(seat);
    if (!known || known.filters !== JSON.stringify(filters)) return undefined;
    if (!ids.every((id) => known.ids.has(id))) return undefined;
    return new Set(ids.filter((id) => known.matching.has(id)));
  }

  done(seat: number): void {
    this.gate.skip(seat);
    this.locations.skip(seat);
    if (seat === MAIN_SEAT) this.cut.settle(undefined);
  }
}
