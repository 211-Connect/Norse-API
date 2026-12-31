import { Injectable, Logger } from '@nestjs/common';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import {
  AggregationsStringTermsAggregate,
  QueryDslQueryContainer,
  SearchRequest,
} from '@elastic/elasticsearch/lib/api/types';
import { TenantConfigService } from 'src/cms-config/tenant-config.service';
import { FacetConfig } from 'src/cms-config/types/facet-config';
import { PinnedResourcesMode } from 'src/cms-config/types/search-config-cache';
import { HeadersDto } from 'src/common/dto/headers.dto';
import { readBesideList } from 'src/common/degraded/degraded-scope';
import { shardPreference } from 'src/common/elasticsearch/shard-preference';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { withSpan } from 'src/common/tracing/with-span';
import { MetricsService } from 'src/metrics/metrics.service';
import { SearchResourcesBodyDto } from './dto/search-body.dto';
import { SearchResourcesQueryDto } from './dto/search-query.dto';
import {
  RelevanceCutoffDto,
  SearchResponse,
  SearchSource,
} from './dto/search-response.dto';
import {
  CUTOFF_PROBE_TTL_MS,
  HybridSearchService,
} from './hybrid-search.service';
import { AreaFilter } from './internal/area/area-match';
import { relevanceCutoffCacheKey } from './internal/cache-key/relevance-cutoff-cache-key';
import {
  publicSourceOf,
  runFactsOf,
  totalOf,
} from './internal/hybrid-response';
import { assertQueryLength, describeQueryForLog } from './internal/query-log';
import {
  buildHardTaxonomyScopeFilter,
  buildHybridScoredQuery,
  buildHybridSort,
  buildScoreFunctions,
  type PredictedTaxonomy,
} from './internal/ranking/summed-score';
import { SEARCH_SOURCE_EXCLUDES } from './internal/response-fields';
import {
  SearchIdentity,
  searchFingerprint,
} from './internal/search-fingerprint';
import { searchPastWindow } from './internal/search-past-window';
import { SearchUtilsService } from './search-utils.service';

const TOPICS = 10;
const TOPIC_CANDIDATES = 500;

export type HybridSearchV1Options = {
  headers: HeadersDto;
  query: SearchResourcesQueryDto;
  body?: SearchResourcesBodyDto;
  area?: AreaFilter;
};

type Scope = {
  index: string;
  preference: string;
  identity: SearchIdentity;
  filters: QueryDslQueryContainer[];
};

type Signals = {
  queryVector: number[] | undefined;
  predicted: PredictedTaxonomy[];
  tenantFacets: FacetConfig[];
  pinnedMode: PinnedResourcesMode;
};

type Cut = { keptIds: string[] | null; cutoff?: RelevanceCutoffDto };

/**
 * The hybrid search of `/search` (v1, frozen): one query that sums the text,
 * meaning, topic and distance scores. `HybridSearchService` holds the v2 search
 * and lends the embedding, the topic lookup and the cutoff probe.
 */
@Injectable()
export class HybridSearchV1Service {
  private readonly logger = new Logger(HybridSearchV1Service.name);

  constructor(
    private readonly elasticsearchService: ElasticsearchService,
    private readonly tenantConfigService: TenantConfigService,
    private readonly requestCacheService: RequestCacheService,
    private readonly hybridSearchService: HybridSearchService,
    private readonly metrics: MetricsService,
  ) {}

  async search(options: HybridSearchV1Options): Promise<SearchResponse> {
    const { request, tenantFacets, cutoff, lang } = await withSpan(
      'hybrid.prepare',
      async (span) => {
        const prepared = await this.prepare(options, { ranked: true });
        span.setAttributes({
          'hybrid.fused': false,
          'hybrid.cutoff': prepared.cutoff !== undefined,
          'hybrid.need_counts': false,
        });
        return prepared;
      },
    );
    const data = await this.metrics.observeDownstream(
      'elasticsearch',
      'hybrid_search',
      () =>
        searchPastWindow(
          (part) =>
            this.elasticsearchService.search<
              SearchSource,
              Record<string, AggregationsStringTermsAggregate>
            >(part),
          request,
        ),
    );
    const hits = (data.hits.hits ?? []).map((hit) => ({
      _index: hit._index,
      _id: hit._id,
      _score: hit._score ?? null,
      _source: publicSourceOf(hit._source, lang),
      sort: hit.sort as number[] | undefined,
    }));

    return {
      search: {
        ...runFactsOf(data),
        hits: {
          total: { value: totalOf(data.hits.total) ?? 0, relation: 'eq' },
          max_score: hits[0]?._score ?? null,
          hits,
        },
      },
      facets: SearchUtilsService.transformAggregations(
        tenantFacets,
        data.aggregations,
        lang,
      ),
      ...(cutoff && { relevance_cutoff: cutoff }),
    };
  }

  /** The request behind the map. It ranks only when the cutoff needs scores. */
  async buildPinsRequest(
    options: HybridSearchV1Options,
  ): Promise<SearchRequest> {
    const ranked = options.query.relevance_cutoff === 'on';
    return (await this.prepare(options, { ranked })).request;
  }

  private async prepare(
    options: HybridSearchV1Options,
    { ranked }: { ranked: boolean },
  ) {
    const scope = await this.scopeOf(options);
    const signals = await this.signalsOf(scope, ranked);
    const { keptIds, cutoff }: Cut =
      options.query.relevance_cutoff === 'on'
        ? await this.cut(scope, signals)
        : { keptIds: null };
    const filters = keptIds
      ? [...scope.filters, { ids: { values: keptIds } }]
      : scope.filters;
    return {
      request: this.requestOf(options.query, { ...scope, filters }, signals),
      tenantFacets: signals.tenantFacets,
      cutoff,
      lang: scope.identity.lang,
    };
  }

  private async scopeOf(options: HybridSearchV1Options): Promise<Scope> {
    const { headers, query: q, area } = options;
    const { filters, coords, distance, age, geo_type, organization_id } = q;
    const geometry = options.body?.geometry;
    const taxonomies = q.taxonomy ?? [];
    const tenantId = headers['x-tenant-id'];
    const lang = headers['accept-language'] || 'en';
    const queryStr = typeof q.query === 'string' ? q.query : String(q.query);
    assertQueryLength(queryStr);

    const index = await this.hybridSearchService.resolveHybridIndex(
      tenantId,
      lang,
    );
    const identity: SearchIdentity = {
      tenantId,
      lang,
      queryStr,
      filters,
      taxonomies,
      coords,
      distance,
      age,
      geoType: geo_type,
      organizationId: organization_id,
      geometry,
      area,
    };
    return {
      index,
      preference: shardPreference('hybrid', searchFingerprint(identity)),
      identity,
      filters: [
        { term: { tenant_id: tenantId } },
        ...SearchUtilsService.buildFilters(
          filters,
          coords,
          distance,
          age,
          geo_type,
          geometry,
          organization_id,
          area,
        ),
        ...(taxonomies.length > 0
          ? [buildHardTaxonomyScopeFilter(taxonomies)]
          : []),
      ],
    };
  }

  private async signalsOf(scope: Scope, ranked: boolean): Promise<Signals> {
    const { index, identity } = scope;
    const { tenantId, queryStr } = identity;
    this.logger.debug(
      `Hybrid search — tenant=${tenantId}, index=${index}, query: ${describeQueryForLog(queryStr)}`,
    );
    const [{ queryVector, predicted }, tenantFacets, searchConfig] =
      await Promise.all([
        this.meaningOf(scope, ranked && queryStr.trim().length > 0),
        readBesideList('filter_counts', () =>
          this.tenantConfigService.getFacets(tenantId),
        ),
        this.tenantConfigService.getSearchConfig(tenantId),
      ]);
    this.logger.log(
      `[Hybrid search] - query: ${describeQueryForLog(queryStr)} | predicted codes: [${predicted
        .map((t) => t.code)
        .join(', ')}] | names: [${predicted.map((t) => t.name).join(', ')}]`,
    );
    return {
      queryVector,
      predicted,
      tenantFacets,
      pinnedMode: SearchUtilsService.resolvePinnedResourcesMode(searchConfig),
    };
  }

  private async meaningOf(
    { identity, preference }: Scope,
    wanted: boolean,
  ): Promise<Pick<Signals, 'queryVector' | 'predicted'>> {
    const queryVector = wanted
      ? await this.hybridSearchService.startEmbedding(identity.queryStr)
      : undefined;
    if (!queryVector) return { queryVector, predicted: [] };
    const predicted = await this.hybridSearchService.getTaxonomyCodes(
      preference,
      {
        knn: {
          field: 'embedding',
          query_vector: queryVector,
          k: TOPICS,
          num_candidates: TOPIC_CANDIDATES,
          filter: [{ term: { tenant_id: identity.tenantId } }],
        },
      },
    );
    return { queryVector, predicted: predicted ?? [] };
  }

  /** Cached, so the kept set is the same on every page of one search. */
  private cut(scope: Scope, signals: Signals): Promise<Cut> {
    const { index, preference, identity, filters } = scope;
    const { queryVector, predicted, pinnedMode } = signals;
    return this.requestCacheService.getOrSet(
      relevanceCutoffCacheKey({ ...identity, pinnedMode }),
      () =>
        withSpan('hybrid.cutoff_probe', () =>
          this.hybridSearchService.probeRelevanceCutoff({
            index,
            preference,
            queryStr: identity.queryStr,
            queryVector,
            predicted,
            filters,
            pinnedMode,
            wordRarity: null,
          }),
        ),
      CUTOFF_PROBE_TTL_MS,
    );
  }

  private requestOf(
    { coords, distance, page, limit, sort }: SearchResourcesQueryDto,
    { index, preference, identity, filters }: Scope,
    { queryVector, predicted, tenantFacets, pinnedMode }: Signals,
  ): SearchRequest {
    const size = limit || 25;
    return {
      index,
      preference,
      from: (page - 1) * size,
      size,
      track_total_hits: true,
      _source: { excludes: SEARCH_SOURCE_EXCLUDES },
      aggs: SearchUtilsService.buildFacetAggregations(
        tenantFacets,
        identity.lang,
      ),
      query: buildHybridScoredQuery({
        queryStr: identity.queryStr,
        predicted,
        filters,
        scoreFunctions: buildScoreFunctions(queryVector, coords, distance ?? 0),
        pinnedMode,
        wordRarity: null,
      }),
      sort: buildHybridSort(sort, coords, pinnedMode),
    };
  }
}
