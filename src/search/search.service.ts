import {
  Injectable,
  NotImplementedException,
  Logger,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import { SearchResourcesQueryDto } from './dto/search-query.dto';
import { SearchResourcesBodyDto } from './dto/search-body.dto';
import { HeadersDto } from '../common/dto/headers.dto';
import {
  AggregationsStringTermsAggregate,
  QueryDslQueryContainer,
  SearchRequest,
} from '@elastic/elasticsearch/lib/api/types';
import { getIndexName } from 'src/common/lib/utils';
import {
  ResolvedLocationDto,
  SearchResponse,
  SearchSource,
} from './dto/search-response.dto';
import { RegionReachService, RegionService } from 'src/region/internal';
import { runReportingLoss } from '../common/degraded/degraded-scope';
import { markNotStorable } from '../common/interceptors/cdn-cache-control.interceptor';
import { AreaFilter } from './internal/area/area-match';
import { resolveArea } from './internal/area/resolve-area';
import { TenantConfigService } from 'src/cms-config/tenant-config.service';
import { OrchestrationConfigService } from 'src/cms-config/orchestration-config.service';
import { fuzzyFallbackFor } from './internal/text-matching/fuzzy-match';
import { SearchUtilsService } from './search-utils.service';
import {
  HybridSearchService,
  NeedScore,
  RankingVersion,
  HybridSearchOptions,
} from './hybrid-search.service';
import { FacetConfig } from 'src/cms-config/types/facet-config';
import { CustomAttribute } from 'src/cms-config/types/custom-attribute';
import { SearchConfigCache } from 'src/cms-config/types/search-config-cache';
import { MetricsService } from 'src/metrics/metrics.service';
import { shardPreference } from 'src/common/elasticsearch/shard-preference';
import { searchFingerprint } from './internal/search-fingerprint';
import { SEARCH_SOURCE_EXCLUDES } from './internal/response-fields';
import { stripEnrichment } from './internal/enrichment-fields';
import { SearchPinsResponseDto } from './dto/search-pins-response.dto';
import {
  SEARCH_PINS_LIMIT,
  toPinsRequest,
  toPinsResponse,
} from './internal/search-pins';

export type QueryType =
  (typeof SearchService.QUERY_TYPE)[keyof typeof SearchService.QUERY_TYPE];

interface ComplexQuery {
  OR?: (string | ComplexQuery)[];
  AND?: (string | ComplexQuery)[];
}

type SearchOptions = {
  headers: HeadersDto;
  query: SearchResourcesQueryDto;
  body?: SearchResourcesBodyDto;
  /** Set by `withArea`; never by a caller. */
  area?: AreaFilter;
  /** Set by the v2 routes only; absent means v1 rules. Hybrid pins only. */
  rankingVersion?: RankingVersion;
  /** Set by the v2 pins route: `service` pins every copy of the kept services. Hybrid pins only. */
  groupBy?: 'service' | 'location';
  /** Set by the v2 pins route: the need list of the kept set. Hybrid pins only. */
  needScores?: NeedScore[];
  /** Set by the v2 pins route: the used urgency of the kept set. Hybrid pins only. */
  urgencyBoost?: { code: 'U-1' | 'U-2' | 'U-3' | 'U-4'; score: number };
  /** Set by the v2 pins route: the words of a named org of the kept set. Hybrid pins only. */
  nameWords?: string[];
  nameWordsWithPlace?: string[];
  /** Set by the v2 pins route: the picks and the need tab of the list. Hybrid pins only. */
  selectedNeeds?: string[];
  memberNeeds?: string[][];
  memberStrong?: boolean;
  fusionPlanFor?: HybridSearchOptions['fusionPlanFor'];
} & Pick<
  HybridSearchOptions,
  'list' | 'listNeeds' | 'showsNothing' | 'crisisPins' | 'eligibility'
>;

@Injectable()
export class SearchService {
  private readonly logger: Logger;

  private static readonly ES_FIELDS = {
    TAXONOMY_RAW: 'taxonomies.code.raw',
  };

  constructor(
    private readonly elasticsearchService: ElasticsearchService,
    private readonly tenantConfigService: TenantConfigService,
    private readonly orchestrationConfigService: OrchestrationConfigService,
    private readonly hybridSearchService: HybridSearchService,
    private readonly metrics: MetricsService,
    private readonly regionService: RegionService,
    private readonly regionReach: RegionReachService,
  ) {
    this.logger = new Logger(SearchService.name);
  }

  static readonly QUERY_TYPE = {
    MATCH_ALL: 'match_all',
    KEYWORD: 'keyword',
    TAXONOMY: 'taxonomy',
    MORE_LIKE_THIS: 'more_like_this',
    HYBRID: 'hybrid',
  } as const;

  private isComplexQuery(query: unknown): query is ComplexQuery {
    try {
      if (query != null && typeof query === 'string') {
        const parsed = JSON.parse(query);
        return (
          typeof parsed === 'object' &&
          (Array.isArray(parsed.OR) || Array.isArray(parsed.AND))
        );
      }

      const obj = query as Record<string, unknown>;
      return (
        query != null &&
        typeof query === 'object' &&
        (Array.isArray(obj.OR) || Array.isArray(obj.AND))
      );
    } catch {
      return false;
    }
  }

  private assertSearchableQuery(query: SearchResourcesQueryDto['query']): void {
    const isStringQuery = typeof query === 'string';
    const isStringArrayQuery =
      Array.isArray(query) && query.every((entry) => typeof entry === 'string');

    if (!(isStringQuery || isStringArrayQuery || this.isComplexQuery(query))) {
      throw new BadRequestException('Invalid query type');
    }
  }

  async searchResources(input: SearchOptions): Promise<SearchResponse> {
    this.assertSearchableQuery(input.query.query);

    return this.inArea(input, async ({ options, resolved }) => {
      const response = await this.searchWithin(options);
      return resolved ? { ...response, resolved_location: resolved } : response;
    });
  }

  /**
   * Runs `search` in the settled area. An area that lost a Region read keeps
   * the answer out of shared caches.
   */
  private async inArea<T extends object>(
    input: SearchOptions,
    search: (
      area: Awaited<ReturnType<SearchService['withArea']>>,
    ) => Promise<T>,
  ): Promise<T> {
    const { result: area, degraded } = await runReportingLoss(() =>
      this.withArea(input),
    );
    const answer = await search(area);
    return degraded ? markNotStorable(answer) : answer;
  }

  /**
   * Settles an area search (`region`) once for every search path: checks the
   * Regions exist (400 otherwise), fills `radius_match`/`unlocated` from the
   * tenant's CMS search settings when the caller left them out, and loads the
   * Regions grown by `distance` miles — see docs/area-search.md. The area
   * carries `distance` from here on; the query's own `distance` becomes 0, so
   * ranking (the hybrid distance decay) is the same at every radius.
   */
  private async withArea(
    options: SearchOptions,
  ): Promise<{ options: SearchOptions; resolved?: ResolvedLocationDto }> {
    const { area, resolved } = await resolveArea(
      options.query,
      this.regionService,
      this.regionReach,
      () =>
        this.tenantConfigService
          .getSearchConfig(options.headers['x-tenant-id'])
          .catch((): SearchConfigCache => ({})),
      { rankingVersion: options.rankingVersion },
    );
    return area
      ? {
          options: {
            ...options,
            query: { ...options.query, distance: 0 },
            area,
          },
          resolved,
        }
      : { options };
  }

  private async searchWithin(options: SearchOptions): Promise<SearchResponse> {
    if (options.query.query_type === 'hybrid') {
      return this.hybridSearchService.searchHybrid(options);
    }

    const { request, queryType, tenantFacets, locale } =
      await this.buildClassicRequest(options);

    const data = await this.metrics.observeDownstream(
      'elasticsearch',
      `resources_${queryType}`,
      () =>
        this.elasticsearchService.search<
          SearchSource,
          Record<string, AggregationsStringTermsAggregate>
        >(request),
    );

    if (data.hits?.hits) {
      data.hits.hits = data.hits.hits.map((hit) => {
        if (hit._source) {
          const normalizedFacets = SearchUtilsService.normalizeDocFacets(
            hit._source,
            locale,
          );
          hit._source = {
            ...stripEnrichment(hit._source),
            facets: normalizedFacets,
          };
        }
        return hit;
      });
    }

    const facets = SearchUtilsService.transformAggregations(
      tenantFacets,
      data.aggregations,
      locale,
    );

    const totalHits =
      typeof data.hits.total === 'number'
        ? data.hits.total
        : (data.hits.total?.value ?? 0);

    this.logger.debug(
      `Search completed: ${totalHits} results, ${facets.length} facets`,
    );

    return {
      search: {
        took: data.took,
        timed_out: data.timed_out,
        _shards: {
          total: data._shards.total,
          successful: data._shards.successful,
          skipped: data._shards.skipped ?? 0,
          failed: data._shards.failed,
        },
        hits: data.hits,
      },
      facets,
    };
  }

  /**
   * Every location a search matches, up to `SEARCH_PINS_LIMIT`: the same request
   * as `searchResources` narrowed by `toPinsRequest`, so the two cannot disagree
   * on what matches.
   */
  async searchPins(options: SearchOptions): Promise<SearchPinsResponseDto> {
    const { query: q } = options;
    this.assertSearchableQuery(q.query);

    return this.inArea(options, (area) => this.pinsIn(area.options, q));
  }

  private async pinsIn(
    options: SearchOptions,
    q: SearchResourcesQueryDto,
  ): Promise<SearchPinsResponseDto> {
    const pinsOptions = {
      ...options,
      query: { ...q, page: 1, limit: SEARCH_PINS_LIMIT },
    };
    // v1 never sets rankingVersion, so its request is unchanged.

    const withServiceId = options.rankingVersion === 'v2';
    const isHybrid = q.query_type === 'hybrid';
    const built = isHybrid
      ? await this.hybridSearchService.buildPinsRequest(pinsOptions)
      : { request: (await this.buildClassicRequest(pinsOptions)).request };
    if ('needListFailed' in built && built.needListFailed) {
      throw new ServiceUnavailableException('the need list could not be read');
    }
    const { request } = built;
    const groupKeyOfDoc =
      'groupKeyOfDoc' in built ? built.groupKeyOfDoc : undefined;

    const data = await this.metrics.observeDownstream(
      'elasticsearch',
      isHybrid ? 'hybrid_pins' : 'resources_pins',
      () =>
        this.elasticsearchService.search<SearchSource>(
          toPinsRequest(request, withServiceId),
        ),
    );

    return toPinsResponse(data, groupKeyOfDoc, withServiceId);
  }

  private async buildClassicRequest(options: SearchOptions) {
    const { headers, query: q } = options;
    const {
      query,
      query_type,
      page,
      limit,
      filters,
      organization_id,
      coords,
      distance,
      age,
      geo_type,
      sort,
    } = q;

    const isComplexObjectQuery = this.isComplexQuery(query);

    const { geometry } = options.body || {};
    const tenantId = headers['x-tenant-id'];

    const indexName = getIndexName(headers, 'resources');

    const locale = headers['accept-language'] || 'en';

    this.logger.debug(
      `searchResources - index name = ${indexName}, locale = ${locale}`,
    );

    const { tenantFacets, customAttributes, searchConfig } =
      await this.getTenantSearchConfig(tenantId);

    const searchableCustomAttributeFields = customAttributes
      .filter((attr) => attr.searchable === true)
      .flatMap((attr) => [
        `attribute_values.${attr.source_column}.value`,
        `attribute_values.${attr.source_column}.label`,
      ]);

    this.logger.debug(
      `Found ${searchableCustomAttributeFields.length / 2} searchable custom attribute fields`,
    );

    const aggregations = SearchUtilsService.buildFacetAggregations(
      tenantFacets,
      locale,
    );

    this.logger.debug(
      `Built ${Object.keys(aggregations).length} aggregations from ${tenantFacets.length} facet configs`,
    );

    const queryFilters = SearchUtilsService.buildFilters(
      filters,
      coords,
      distance,
      age,
      geo_type,
      geometry,
      organization_id,
      options.area,
    );

    const queryType: QueryType = this.getQueryType(query, query_type);

    let parsedComplexQuery = null;
    if (isComplexObjectQuery) {
      parsedComplexQuery =
        typeof query === 'string' ? JSON.parse(query) : query;
    }

    let specificQuery: Partial<SearchRequest>;

    if (parsedComplexQuery && queryType !== SearchService.QUERY_TYPE.TAXONOMY) {
      throw new BadRequestException(
        'Complex query object is only supported when query_type is taxonomy',
      );
    }

    if (queryType === 'taxonomy' && parsedComplexQuery) {
      this.logger.debug('Using complex query logic');

      try {
        this.validateComplexQuery(parsedComplexQuery);
        specificQuery = this.getComplexQueryObject(
          parsedComplexQuery,
          queryFilters,
        );
      } catch (error) {
        throw new BadRequestException(
          `Invalid query structure: ${error.message}`,
        );
      }
    } else {
      this.logger.debug('Using simple query logic');
      const queryText = Array.isArray(query)
        ? query.join(',')
        : typeof query === 'string'
          ? query
          : '';

      specificQuery = this.getQueryObject(
        queryType,
        queryText,
        queryFilters,
        searchableCustomAttributeFields,
      );
    }

    const finalQuery: SearchRequest = {
      index: indexName,
      from: (page - 1) * limit,
      size: limit || 25,
      _source_excludes: SEARCH_SOURCE_EXCLUDES,
      sort: SearchUtilsService.buildSort(
        coords,
        sort,
        queryType,
        SearchUtilsService.resolvePinnedResourcesMode(searchConfig),
      ),
      aggs: aggregations,
      preference: shardPreference(
        queryType,
        searchFingerprint({
          tenantId,
          lang: locale,
          queryStr: typeof query === 'string' ? query : JSON.stringify(query),
          filters,
          taxonomies: [],
          coords,
          distance,
          age,
          geoType: geo_type,
          organizationId: organization_id,
          geometry,
          area: options.area,
        }),
      ),
      ...specificQuery,
    };

    return { request: finalQuery, queryType, tenantFacets, locale };
  }

  private getQueryType(
    query: string | string[] | ComplexQuery,
    queryType: string,
  ): QueryType {
    if (queryType === 'text') {
      if (Array.isArray(query)) {
        throw new NotImplementedException(
          `Query type "text" not supported for query array`,
        );
      }

      if (this.isComplexQuery(query)) {
        throw new BadRequestException(
          'Complex query object is not supported for text query_type',
        );
      }

      return query.length > 0
        ? SearchService.QUERY_TYPE.KEYWORD
        : SearchService.QUERY_TYPE.MATCH_ALL;
    }

    switch (queryType) {
      case 'taxonomy':
        return SearchService.QUERY_TYPE.TAXONOMY;
      case 'more_like_this':
        return SearchService.QUERY_TYPE.MORE_LIKE_THIS;
      case 'hybrid':
        return SearchService.QUERY_TYPE.HYBRID;
      default:
        this.logger.warn(
          `Rejected invalid query_type (possible injection attempt): ${queryType}`,
        );
        throw new BadRequestException('Invalid query type specified');
    }
  }

  private getQueryObject(
    queryType: QueryType,
    query: string,
    filters: QueryDslQueryContainer[],
    customAttributeFields: string[],
  ): Partial<SearchRequest> {
    const baseBool = { filter: filters };
    const fieldsWithCustomAttributes = [
      ...SearchUtilsService.FIELDS_TO_QUERY,
      ...customAttributeFields,
    ];

    const exactClause: QueryDslQueryContainer = {
      multi_match: {
        analyzer: 'standard',
        operator: 'AND',
        fields: fieldsWithCustomAttributes,
        query,
      },
    };
    const nestedExactClause: QueryDslQueryContainer = {
      multi_match: {
        analyzer: 'standard',
        operator: 'AND',
        fields: SearchUtilsService.NESTED_FIELDS_TO_QUERY,
        query,
      },
    };

    switch (queryType) {
      case 'keyword':
        return {
          query: {
            bool: {
              ...baseBool,
              should: [
                exactClause,
                // `operator: AND` requires every token to match and this index
                // has no stemming, so one transposed letter returned nothing at
                // all. The fallback is de-boosted far enough that it only
                // decides anything when the clause above matched nothing.
                fuzzyFallbackFor(exactClause),
                {
                  nested: {
                    path: 'taxonomies',
                    query: nestedExactClause,
                  },
                },
                {
                  nested: {
                    path: 'taxonomies',
                    query: fuzzyFallbackFor(nestedExactClause),
                  },
                },
              ],
              minimum_should_match: 1,
            },
          },
        };

      case 'taxonomy':
        const queryForSearch = Array.isArray(query)
          ? query
          : typeof query === 'string'
            ? query.split(',')
            : [query];
        return {
          query: {
            bool: {
              ...baseBool,
              must: [
                {
                  nested: {
                    path: 'taxonomies',
                    query: {
                      bool: {
                        should: queryForSearch.map((el: string) => ({
                          match_phrase_prefix: {
                            'taxonomies.code': {
                              query: el,
                            },
                          },
                        })),
                        minimum_should_match: 1,
                      },
                    },
                  },
                },
              ],
            },
          },
        };

      case 'more_like_this':
        return {
          query: {
            bool: {
              must: [
                {
                  more_like_this: {
                    fields: fieldsWithCustomAttributes,
                    like: query,
                    min_term_freq: 1,
                    max_query_terms: 12,
                  },
                },
              ],
              filter: filters,
            },
          },
        };
      case 'match_all':
        return {
          query: {
            bool: {
              must: {
                match_all: {},
              },
              filter: filters,
            },
          },
        };

      default:
        throw new NotImplementedException(
          `Query for "${queryType}" not implemented`,
        );
    }
  }

  private validateComplexQuery(query: ComplexQuery): void {
    const validateNode = (node: string | ComplexQuery, depth = 1) => {
      if (depth > 5) {
        throw new Error(
          'Query nesting depth exceeds maximum allowed (5 levels)',
        );
      }

      if (typeof node === 'string') {
        if (!node.trim()) {
          throw new Error('Empty string expressions are not allowed');
        }
        return;
      }

      if (node.OR?.length === 1 || node.AND?.length === 1) {
        throw new Error('OR/AND operations must have at least 2 operands');
      }

      if (node.OR) {
        node.OR.forEach((item) => validateNode(item, depth + 1));
      }

      if (node.AND) {
        node.AND.forEach((item) => validateNode(item, depth + 1));
      }
    };

    validateNode(query);
  }

  private getComplexQueryObject(
    query: ComplexQuery,
    filters: QueryDslQueryContainer[],
  ): Partial<SearchRequest> {
    const parsedQuery = typeof query === 'string' ? JSON.parse(query) : query;

    const buildTermQuery = (code: string): QueryDslQueryContainer => ({
      nested: {
        path: 'taxonomies',
        query: {
          term: {
            'taxonomies.code.raw': code,
          },
        },
      },
    });

    const processBoolQuery = (
      expression: string | ComplexQuery,
    ): QueryDslQueryContainer => {
      if (
        typeof expression === 'object' &&
        'OR' in expression &&
        Array.isArray(expression.OR)
      ) {
        return {
          bool: {
            should: expression.OR.map((item) => {
              if (typeof item === 'string') {
                return buildTermQuery(item);
              }
              return processBoolQuery(item);
            }),
            minimum_should_match: 1,
          },
        };
      }

      if (
        typeof expression === 'object' &&
        'AND' in expression &&
        Array.isArray(expression.AND)
      ) {
        return {
          bool: {
            must: expression.AND.map((item) => {
              if (typeof item === 'string') {
                return buildTermQuery(item);
              }
              return processBoolQuery(item);
            }),
          },
        };
      }

      if (typeof expression === 'string') {
        return buildTermQuery(expression);
      }

      throw new Error(`Invalid query structure: ${JSON.stringify(expression)}`);
    };

    return {
      query: {
        bool: {
          must: processBoolQuery(parsedQuery),
          filter: filters,
        },
      },
    };
  }

  /**
   * Fetches facets, custom attributes, and search config with a 2-second timeout.
   * Returns empty arrays / empty config if the timeout is reached.
   * It prevents the search endpoint from being blocked by slow responses from config services.
   */
  private async getTenantSearchConfig(tenantId: string): Promise<{
    tenantFacets: FacetConfig[];
    customAttributes: CustomAttribute[];
    searchConfig: SearchConfigCache;
  }> {
    let timeoutId: NodeJS.Timeout;

    const timeoutPromise = new Promise<{
      tenantFacets: FacetConfig[];
      customAttributes: CustomAttribute[];
      searchConfig: SearchConfigCache;
    }>((resolve) => {
      timeoutId = setTimeout(() => {
        this.logger.warn(
          `Timeout fetching search config, facets and custom attributes for tenant ${tenantId}, using empty values`,
        );
        resolve({
          tenantFacets: [],
          customAttributes: [],
          searchConfig: {},
        });
      }, 2000);
    });

    const dataPromise = Promise.all([
      this.tenantConfigService.getFacets(tenantId).catch((err) => {
        this.logger.error(`Error fetching facets for tenant ${tenantId}:`, err);
        return [];
      }),
      this.orchestrationConfigService
        .getCustomAttributesByTenantId(tenantId)
        .catch(() => {
          this.logger.error(
            `Error fetching custom attributes for tenant ${tenantId}, using empty array`,
          );
          return [];
        }),
      this.tenantConfigService.getSearchConfig(tenantId).catch(() => {
        this.logger.error(
          `Error fetching search config for tenant ${tenantId}, using empty config`,
        );
        return {};
      }),
    ]).then(([tenantFacets, customAttributes, searchConfig]) => {
      // Clear timeout to prevent memory leak
      clearTimeout(timeoutId);
      return { tenantFacets, customAttributes, searchConfig };
    });

    return Promise.race([dataPromise, timeoutPromise]);
  }
}
