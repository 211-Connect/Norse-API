import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { noteDegraded } from 'src/common/degraded/degraded-scope';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { MetricsService } from 'src/metrics/metrics.service';
import { RegionService, type NameSlices } from 'src/region/internal';
import type { EarlyTownSignals } from 'src/search/hybrid-search.service';
import { resolveHybridIndex } from 'src/search/internal/hybrid-index';
import {
  foldName,
  nameEvidence,
  queryWords,
  resolveTown,
  toCandidate,
  townSlices,
  TownResolution,
} from './detect';

export const TENANT_STATES_TTL_MS = 60 * 60 * 1000;
export const NAMED_IN_TTL_MS = 60 * 60 * 1000;
export const TENANT_STATE_MIN_SHARE = 0.01;
const STATE_FIELD = 'location.physical_address.state';
const CITY_FIELD = 'location.physical_address.city';
const MAX_STATES = 10;
const MAX_CITIES = 5000;

export interface TenantPlaces {
  states: string[];
  cityDocs: Map<string, number>;
}

interface StatesAggregation {
  timed_out?: boolean;
  _shards?: { failed?: number };
  hits: { total?: number | { value: number } };
  aggregations?: {
    states?: { buckets: { key: string; doc_count: number }[] };
    cities?: { buckets: { key: string; doc_count: number }[] };
  };
}

@Injectable()
export class TypedTownService {
  private readonly logger = new Logger(TypedTownService.name);
  private readonly statesByTenant = new Map<
    string,
    { places: TenantPlaces; at: number }
  >();

  constructor(
    private readonly elasticsearch: ElasticsearchService,
    private readonly cache: RequestCacheService,
    private readonly metrics: MetricsService,
    private readonly regions: RegionService,
  ) {}

  /** States that hold at least 1% of the tenant's documents, and the tenant documents per folded city name. A failure throws and is not cached. */
  async tenantPlaces(tenantId: string, lang: string): Promise<TenantPlaces> {
    const cached = this.statesByTenant.get(tenantId);
    if (cached && Date.now() - cached.at < TENANT_STATES_TTL_MS) {
      return cached.places;
    }
    const index = await resolveHybridIndex(
      {
        elasticsearch: this.elasticsearch,
        cache: this.cache,
        metrics: this.metrics,
        logger: this.logger,
      },
      tenantId,
      lang,
    );
    const response = (await this.metrics.observeDownstream(
      'elasticsearch',
      'typed_town_states',
      () =>
        this.elasticsearch.search({
          index,
          size: 0,
          track_total_hits: true,
          query: { term: { tenant_id: tenantId } },
          aggs: {
            states: { terms: { field: STATE_FIELD, size: MAX_STATES } },
            cities: { terms: { field: CITY_FIELD, size: MAX_CITIES } },
          },
        }),
    )) as unknown as StatesAggregation;
    const total =
      typeof response.hits.total === 'number'
        ? response.hits.total
        : (response.hits.total?.value ?? 0);
    const buckets = response.aggregations?.states?.buckets;
    const cityBuckets = response.aggregations?.cities?.buckets;
    if (
      response.timed_out ||
      (response._shards?.failed ?? 0) > 0 ||
      total <= 0 ||
      !buckets?.length ||
      !cityBuckets
    ) {
      throw new Error('Tenant places unreadable');
    }
    const states = buckets
      .filter((b) => b.doc_count >= total * TENANT_STATE_MIN_SHARE)
      .map((b) => b.key);
    const cityDocs = new Map<string, number>();
    for (const { key, doc_count } of cityBuckets) {
      const city = foldName(key);
      cityDocs.set(city, (cityDocs.get(city) ?? 0) + doc_count);
    }
    const places = { states, cityDocs };
    this.statesByTenant.set(tenantId, { places, at: Date.now() });
    return places;
  }

  private namedIn(slices: NameSlices, states: string[]) {
    const digest = createHash('sha1')
      .update(JSON.stringify([slices.names, slices.zips, [...states].sort()]))
      .digest('hex');
    return this.cache.getOrSet(
      `typed-town:named-in:${digest}`,
      () => this.regions.namedIn(slices, states),
      NAMED_IN_TTL_MS,
    );
  }

  /** The town the text names. A failure answers `none` with `failed` and marks the request degraded. */
  async resolve(
    text: string,
    tenantId: string,
    lang: string,
    signals: Promise<EarlyTownSignals>,
  ): Promise<TownResolution & { failed?: true }> {
    const words = queryWords(text);
    if (words.length === 0) return { kind: 'none' };
    try {
      const { states, cityDocs } = await this.tenantPlaces(tenantId, lang);
      const found = await this.namedIn(townSlices(words), states);
      const { wordDocs } = await signals;
      return resolveTown(
        words,
        found.map(({ region, names }) => toCandidate(region, names)),
        (slice) => nameEvidence(slice, cityDocs, wordDocs),
      );
    } catch (error) {
      this.logger.warn(
        `Typed town lookup failed: ${(error as Error)?.name ?? 'error'}`,
      );
      noteDegraded();
      return { kind: 'none', failed: true };
    }
  }
}
