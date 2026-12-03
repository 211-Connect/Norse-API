import { Injectable, Logger } from '@nestjs/common';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { noteDegraded } from 'src/common/degraded/degraded-scope';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { MetricsService } from 'src/metrics/metrics.service';
import { RegionService } from 'src/region/internal';
import type { EarlyTownSignals } from 'src/search/hybrid-search.service';
import { resolveHybridIndex } from 'src/search/internal/hybrid-index';
import {
  queryWords,
  resolveTown,
  townInOrg,
  toCandidate,
  townSlices,
  TownResolution,
} from './detect';

export const TENANT_STATES_TTL_MS = 60 * 60 * 1000;
export const TENANT_STATE_MIN_SHARE = 0.01;
const STATE_FIELD = 'location.physical_address.state';
const MAX_STATES = 10;

interface StatesAggregation {
  timed_out?: boolean;
  _shards?: { failed?: number };
  hits: { total?: number | { value: number } };
  aggregations?: {
    states?: { buckets: { key: string; doc_count: number }[] };
  };
}

@Injectable()
export class TypedTownService {
  private readonly logger = new Logger(TypedTownService.name);
  private readonly statesByTenant = new Map<
    string,
    { states: string[]; at: number }
  >();

  constructor(
    private readonly elasticsearch: ElasticsearchService,
    private readonly cache: RequestCacheService,
    private readonly metrics: MetricsService,
    private readonly regions: RegionService,
  ) {}

  /** States that hold at least 1% of the tenant's documents. A failure throws and is not cached. */
  async tenantStates(tenantId: string, lang: string): Promise<string[]> {
    const cached = this.statesByTenant.get(tenantId);
    if (cached && Date.now() - cached.at < TENANT_STATES_TTL_MS) {
      return cached.states;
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
          },
        }),
    )) as unknown as StatesAggregation;
    const total =
      typeof response.hits.total === 'number'
        ? response.hits.total
        : (response.hits.total?.value ?? 0);
    const buckets = response.aggregations?.states?.buckets;
    if (
      response.timed_out ||
      (response._shards?.failed ?? 0) > 0 ||
      total <= 0 ||
      !buckets?.length
    ) {
      throw new Error('Tenant states unreadable');
    }
    const states = buckets
      .filter((b) => b.doc_count >= total * TENANT_STATE_MIN_SHARE)
      .map((b) => b.key);
    this.statesByTenant.set(tenantId, { states, at: Date.now() });
    return states;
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
      const states = await this.tenantStates(tenantId, lang);
      const found = await this.regions.namedIn(townSlices(words), states);
      const resolved = resolveTown(
        words,
        found.map(({ region, names }) => toCandidate(region, names)),
      );
      const { claim } = await signals;
      if (
        resolved.kind === 'apply' &&
        (claim.status === 'failed' ||
          townInOrg(resolved.matched_text, claim.orgNames))
      ) {
        const { region, matched_text } = resolved;
        return {
          kind: 'offer',
          reason: 'weak_match',
          options: [{ region, matched_text }],
        };
      }
      return resolved;
    } catch (error) {
      this.logger.warn(
        `Typed town lookup failed: ${(error as Error)?.name ?? 'error'}`,
      );
      noteDegraded();
      return { kind: 'none', failed: true };
    }
  }
}
