import {
  Controller,
  Get,
  Post,
  HttpCode,
  Query,
  Body,
  Req,
  Version,
  BadRequestException,
  ValidationPipe,
  UseGuards,
  applyDecorators,
  Header,
  Logger,
} from '@nestjs/common';
import { SearchService } from './search.service';
import {
  ApiBody,
  ApiHeader,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { ZodValidationPipe } from '../common/pipes/zod-validation-pipe';
import { SearchResourcesQueryDto } from './dto/search-query.dto';
import { SearchResponseDto } from './dto/search-response.dto';
import { SearchPinsResponseDto } from './dto/search-pins-response.dto';
import { SearchResourcesBodyDto } from './dto/search-body.dto';
import { HeadersDto, headersSchema } from '../common/dto/headers.dto';
import { CustomHeaders } from '../common/decorators/CustomHeaders';
import { ApiTenantIdQuery, ApiLocaleQuery } from '../common/decorators';
import { ApiSearchNavigationHeaders } from '../analytics/v2/context/analytics-context.swagger';
import { ApiQueryForComplexSearch } from './api-query-decorator';
import { SEARCH_QUERY_TYPES } from './dto/search-query-type';
import { RELEVANCE_CUTOFF_VALUES } from './internal/relevance-cutoff/types';
import {
  AREA_DISTANCE_PARAM_DESCRIPTION,
  AREA_MATCH_PARAM_DESCRIPTION,
  RADIUS_MATCH_PARAM_DESCRIPTION,
  RADIUS_MATCH_VALUES,
  AREA_MATCH_VALUES,
  UNLOCATED_PARAM_DESCRIPTION,
  UNLOCATED_VALUES,
  REGION_PARAM_DESCRIPTION,
} from './internal/area/area-match';
import { HttpException, HttpStatus } from '@nestjs/common';
import { SearchResponse } from './dto/search-response.dto';
import {
  RequireCdnUrlMirrors,
  SetCdnCacheTTL,
} from 'src/common/decorators/cdn-cache-ttl.decorator';
import { ONE_HOUR } from 'src/common/const';
import { AiSearchReRankResponseDto } from './dto/ai-search-re-rank-response.dto';
import { AiSearchService } from './ai-search.service';
import { AiSearchReRankQueryDto } from './dto/ai-search-re-rank-query.dto';
import { AiSearchPredictResponseDto } from './dto/ai-search-predict-response.dto';
import { AiSearchPredictQueryDto } from './dto/ai-search-predict-query.dto';
import { ArcjetGuard } from '../common/guards/arcjet.guard';
import { X_TENANT_ID_HEADER_DESCRIPTION } from '../common/swagger/header-descriptions';
import {
  SearchType,
  UsageMetricsService,
  searchOutcomeFromHits,
  searchTypeFor,
} from '../metrics/usage-metrics.service';
import { SearchEventService } from '../analytics/v2/events/search-event.service';
import { Request } from 'express';
import { V1_AND_LEGACY } from '../common/versioning/api-version';
import { setSearchIdHeader } from '../common/request-id/request-id';
import { SEARCH_RESPONSE_HEADERS } from '../common/swagger/response-headers';

// Shared Swagger descriptions for params documented identically on both the GET
// and POST /search handlers — kept here so the two endpoints can't drift.
const QUERY_TYPE_PARAM_DESCRIPTION =
  'Matching engine used to select results: `text` (default, lexical), ' +
  '`taxonomy` (HSIS code scope), `more_like_this`, and `hybrid` (lexical + ' +
  'semantic vector + geographic proximity). Orthogonal to `sort`, which ' +
  'controls result ordering.';

const SORT_PARAM_DESCRIPTION =
  'Presentation order of results. Independent of `query_type`: the query ' +
  'engine decides which resources match, `sort` decides their order. ' +
  "Pinned/prioritized resource handling is controlled by the tenant's " +
  '`pinned_resources_mode` setting (`boost` by default; `top` hard-sorts them ' +
  'first; `ignore` disables them). For `hybrid` search, `boost` folds ' +
  'pinned/priority into the relevance score; for other query types, `ignore` ' +
  'removes the priority sort tier while other modes preserve it. Values: ' +
  '`relevance` (default — best match first; under `hybrid`, geographic ' +
  'proximity is folded into the relevance score), `distance` (nearest first; ' +
  'requires `coords`, otherwise falls back to `relevance`), `name` ' +
  '(alphabetical by resource name), `organization` (alphabetical by provider ' +
  'name). Honored for all query types, including `hybrid`.';

const RELEVANCE_CUTOFF_PARAM_DESCRIPTION =
  'Opt-in trimming of low-relevance results (hybrid search only; ignored for ' +
  'other query types). `off` (default) returns the full matched set and leaves ' +
  'the response document unchanged. `on` keeps results scoring at least a ' +
  'fraction of the top score — 0.2 of the top, tightened stepwise (up to 0.5) ' +
  'when more than 1,000 results would survive, and never less than the top-20 ' +
  "results' own scores — and **returns everything when the scores are too " +
  'flat for that to remove anything meaningful** — a uniformly weak result set ' +
  'is reported as such rather than cut arbitrarily. The cut is computed on ' +
  'semantic and lexical relevance only: proximity still filters and ranks, but ' +
  'never decides what is irrelevant, since how far someone will travel is ' +
  'their own choice and not a property of the resource. It is applied as a ' +
  'membership filter rather than a score threshold, so `sort` still orders ' +
  'whatever survives — cut by relevance, then sort by distance, name or ' +
  'organization. When a cutoff applies, `hits.total` reports the kept count ' +
  'and the pre-cutoff total is preserved in ' +
  '`relevance_cutoff.matched_before_cutoff`. A `relevance_cutoff` object is ' +
  'added to the response whenever this param is `on`.';

// The params GET /search and GET /search/pins share. Both handlers document them
// through this so the two endpoints can't drift; pagination stays on GET /search.
const ApiSearchParams = () =>
  applyDecorators(
    ApiQuery({
      name: 'distance',
      required: false,
      description: AREA_DISTANCE_PARAM_DESCRIPTION,
      schema: { default: 0, type: 'integer', minimum: 0 },
    }),
    ApiQuery({ name: 'filters', required: false, schema: { type: 'object' } }),
    ApiQuery({
      name: 'coords',
      required: false,
      description: 'Comma delimited list of longitude,latitude',
      schema: {
        example: '-120.740135,47.751076',
      },
    }),
    ApiQuery({
      name: 'region',
      required: false,
      description: REGION_PARAM_DESCRIPTION,
      schema: { type: 'string', example: 'county:53077' },
    }),
    ApiQuery({
      name: 'area_match',
      required: false,
      enum: AREA_MATCH_VALUES,
      description: AREA_MATCH_PARAM_DESCRIPTION,
      deprecated: true,
    }),
    ApiQuery({
      name: 'radius_match',
      required: false,
      enum: RADIUS_MATCH_VALUES,
      description: RADIUS_MATCH_PARAM_DESCRIPTION,
    }),
    ApiQuery({
      name: 'unlocated',
      required: false,
      enum: UNLOCATED_VALUES,
      description: UNLOCATED_PARAM_DESCRIPTION,
    }),
    ApiQuery({
      name: 'geo_type',
      required: false,
      enum: ['boundary', 'proximity'],
      description:
        "Controls how coords/distance combine with a resource's declared service_area. " +
        '`distance` 0 (the default) means no radius filter. ' +
        'Omitted (default): a result must be within `distance` of `coords` AND have a ' +
        'service_area that geographically contains the exact `coords` point — both required ' +
        '(a result with no map point skips the distance check). ' +
        '`proximity`: a result with a map point must be within `distance` of `coords`, with ' +
        'no service_area check; a result with no map point is returned only if its ' +
        'service_area contains `coords`. With `distance` 0, `proximity` applies no geo ' +
        'filter. `boundary` (deprecated, use `region`): ignores `coords`/`distance` and instead ' +
        'requires a GeoJSON `geometry` in the POST body — matches any resource whose ' +
        'service_area intersects that shape; POST only, 400s on GET without a body. ' +
        'Ignored when `region` is set.',
    }),
    ApiQuery({
      name: 'age',
      required: false,
      description: 'Searcher age used to match minimum_age/service.maximum_age',
      schema: { type: 'integer', minimum: 0 },
    }),
    ApiQuery({
      name: 'query_type',
      required: false,
      enum: SEARCH_QUERY_TYPES,
      description: QUERY_TYPE_PARAM_DESCRIPTION,
      schema: { default: 'text' },
    }),
    ApiQuery({
      name: 'taxonomy',
      required: false,
      description:
        'Comma-delimited HSIS taxonomy codes used as a hard scope for hybrid search (e.g. BM-1400,BM-1700)',
      schema: { type: 'string', example: 'BM-1400,BM-1700' },
    }),
    ApiQuery({
      name: 'sort',
      required: false,
      enum: ['relevance', 'distance', 'name', 'organization'],
      description: SORT_PARAM_DESCRIPTION,
      schema: { default: 'relevance' },
    }),
    ApiQuery({
      name: 'relevance_cutoff',
      required: false,
      enum: RELEVANCE_CUTOFF_VALUES,
      description: RELEVANCE_CUTOFF_PARAM_DESCRIPTION,
      schema: { default: 'off' },
    }),
    ApiQueryForComplexSearch(),
  );

@ApiTags('Search')
@Controller('search')
@ApiTenantIdQuery()
@ApiLocaleQuery()
@ApiHeader({
  name: 'x-api-version',
  description: 'API version',
  required: true,
  schema: {
    default: '1',
  },
})
export class SearchController {
  private readonly logger = new Logger(SearchController.name);

  constructor(
    private readonly searchService: SearchService,
    private readonly aiSearchService: AiSearchService,
    private readonly usageMetrics: UsageMetricsService,
    private readonly searchEvents: SearchEventService,
  ) {}

  @Get()
  @Version(V1_AND_LEGACY)
  @UseGuards(ArcjetGuard)
  @SetCdnCacheTTL(ONE_HOUR)
  @RequireCdnUrlMirrors()
  @ApiResponse({
    status: 200,
    type: SearchResponseDto,
    headers: SEARCH_RESPONSE_HEADERS,
  })
  @ApiHeader({
    name: 'accept-language',
    schema: {
      default: 'en',
    },
  })
  @ApiHeader({
    name: 'x-tenant-id',
    required: true,
    description: X_TENANT_ID_HEADER_DESCRIPTION,
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    schema: { minimum: 25, maximum: 300, default: 25, type: 'integer' },
  })
  @ApiQuery({ name: 'page', required: false, schema: { default: 1 } })
  @ApiSearchParams()
  @ApiSearchNavigationHeaders()
  async getResources(
    @CustomHeaders(new ZodValidationPipe(headersSchema)) headers: HeadersDto,
    @Query(new ValidationPipe({ transform: true, whitelist: true }))
    query: SearchResourcesQueryDto,
    @Req() req: Request,
  ): Promise<SearchResponse> {
    const startedAt = Date.now();
    const response = await this.searchResources(headers, query, req);
    this.searchEvents.recordV1(req, {
      acceptLanguage: headers['accept-language'],
      query,
      response,
      startedAt,
    });
    return response;
  }

  private searchResources(
    headers: HeadersDto,
    query: SearchResourcesQueryDto,
    req: Request,
  ): Promise<SearchResponse> {
    try {
      setSearchIdHeader(req);
      return this.trackSearch(
        req,
        searchTypeFor(query.query_type, query.query),
        this.searchService.searchResources({
          headers,
          query,
        }),
      );
    } catch (error) {
      // Attach minimal context and rethrow a controlled HTTP exception
      const message = error?.message ?? 'Search failed';
      const meta = { tenant: headers['x-tenant-id'], query };
      throw new HttpException(
        { message, meta },
        error?.status ?? HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  @Post()
  @Version(V1_AND_LEGACY)
  @UseGuards(ArcjetGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Deprecation', 'true')
  @ApiOperation({
    deprecated: true,
    summary: 'Search resources by a GeoJSON shape (deprecated)',
    description:
      'Deprecated: search an area with `GET /search?region=…` instead (see ' +
      'docs/area-search.md). This endpoint will be removed.',
  })
  @ApiResponse({
    status: 200,
    description: 'Search resources (POST)',
    type: SearchResponseDto,
    headers: SEARCH_RESPONSE_HEADERS,
  })
  @ApiHeader({
    name: 'accept-language',
    schema: {
      default: 'en',
    },
  })
  @ApiHeader({
    name: 'x-tenant-id',
    required: true,
    description: X_TENANT_ID_HEADER_DESCRIPTION,
  })
  @ApiHeader({
    name: 'Content-Type',
    required: true,
    description: 'application/json',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    schema: { minimum: 25, maximum: 300, default: 25, type: 'integer' },
  })
  @ApiQuery({
    name: 'distance',
    required: false,
    description:
      'Radius in miles. Only takes effect when `coords` is also set.',
    schema: { default: 0, type: 'integer', minimum: 0 },
  })
  @ApiQuery({ name: 'filters', required: false, schema: { type: 'object' } })
  @ApiQuery({
    name: 'coords',
    required: false,
    description: 'Comma delimited list of longitude,latitude',
    schema: {
      example: '-120.740135,47.751076',
    },
  })
  @ApiQuery({
    name: 'geo_type',
    required: false,
    enum: ['boundary', 'proximity'],
    description:
      "Controls how coords/distance combine with a resource's declared service_area. " +
      '`distance` 0 (the default) means no radius filter. ' +
      'Omitted (default): a result must be within `distance` of `coords` AND have a ' +
      'service_area that geographically contains the exact `coords` point — both required ' +
      '(a result with no map point skips the distance check). ' +
      '`proximity`: a result with a map point must be within `distance` of `coords`, with ' +
      'no service_area check; a result with no map point is returned only if its ' +
      'service_area contains `coords`. With `distance` 0, `proximity` applies no geo ' +
      'filter. `boundary`: ignores `coords`/`distance` and instead requires a GeoJSON ' +
      '`geometry` in the POST body — matches any resource whose service_area intersects that ' +
      'shape.',
  })
  @ApiQuery({ name: 'page', required: false, schema: { default: 1 } })
  @ApiQuery({
    name: 'age',
    required: false,
    description: 'Searcher age used to match minimum_age/maximum_age',
    schema: { type: 'integer', minimum: 0 },
  })
  @ApiQuery({
    name: 'query_type',
    required: false,
    enum: SEARCH_QUERY_TYPES,
    description: QUERY_TYPE_PARAM_DESCRIPTION,
    schema: { default: 'text' },
  })
  @ApiQuery({
    name: 'taxonomy',
    required: false,
    description:
      'Comma-delimited HSIS taxonomy codes used as a hard scope for hybrid search (e.g. BM-1400,BM-1700)',
    schema: { type: 'string', example: 'BM-1400,BM-1700' },
  })
  @ApiQuery({
    name: 'sort',
    required: false,
    enum: ['relevance', 'distance', 'name', 'organization'],
    description: SORT_PARAM_DESCRIPTION,
    schema: { default: 'relevance' },
  })
  @ApiQuery({
    name: 'relevance_cutoff',
    required: false,
    enum: RELEVANCE_CUTOFF_VALUES,
    description: RELEVANCE_CUTOFF_PARAM_DESCRIPTION,
    schema: { default: 'off' },
  })
  @ApiQueryForComplexSearch()
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        geometry: {
          type: 'object',
          description: 'GeoJSON geometry',
        },
      },
    },
  })
  getResourcesPost(
    @CustomHeaders(new ZodValidationPipe(headersSchema)) headers: HeadersDto,
    @Query(new ValidationPipe({ transform: true, whitelist: true }))
    query: SearchResourcesQueryDto,
    @Body(new ValidationPipe({ transform: true, whitelist: true }))
    body: SearchResourcesBodyDto,
    @Req() req: Request,
  ) {
    // Counted before removal: who still calls it (docs/area-search.md).
    this.logger.warn(
      `Deprecated POST /search called (tenant=${headers['x-tenant-id']}, geo_type=${query.geo_type ?? 'none'})`,
    );

    // Validate Content-Type
    const contentType = req.headers['content-type'];
    if (!contentType || !contentType.includes('application/json')) {
      throw new BadRequestException('Content-Type must be application/json');
    }

    setSearchIdHeader(req);
    return this.trackSearch(
      req,
      searchTypeFor(query.query_type, query.query),
      this.searchService.searchResources({
        headers,
        query,
        body,
      }),
    );
  }

  @Get('pins')
  @Version(V1_AND_LEGACY)
  @UseGuards(ArcjetGuard)
  @SetCdnCacheTTL(ONE_HOUR)
  @RequireCdnUrlMirrors()
  @ApiOperation({
    summary: 'Map pins for a search',
    description:
      'The locations of a search independent of list pagination, up to 10,000. ' +
      'Takes the same params as GET /search; `page` and `limit` are ignored. ' +
      'Matches without coordinates are left out, including from `total`.',
  })
  @ApiResponse({ status: 200, type: SearchPinsResponseDto })
  @ApiHeader({
    name: 'accept-language',
    schema: {
      default: 'en',
    },
  })
  @ApiHeader({
    name: 'x-tenant-id',
    required: true,
    description: X_TENANT_ID_HEADER_DESCRIPTION,
  })
  @ApiSearchParams()
  getPins(
    @CustomHeaders(new ZodValidationPipe(headersSchema)) headers: HeadersDto,
    @Query(new ValidationPipe({ transform: true, whitelist: true }))
    query: SearchResourcesQueryDto,
  ): Promise<SearchPinsResponseDto> {
    return this.searchService.searchPins({ headers, query });
  }

  @Get('predict')
  @Version(V1_AND_LEGACY)
  @SetCdnCacheTTL(ONE_HOUR)
  @RequireCdnUrlMirrors()
  @ApiResponse({
    status: 200,
    description: 'Classify search intent and return UI guidance',
    type: AiSearchPredictResponseDto,
  })
  @ApiHeader({
    name: 'accept-language',
    schema: {
      default: 'en',
    },
  })
  @ApiHeader({
    name: 'x-tenant-id',
    required: true,
    description: X_TENANT_ID_HEADER_DESCRIPTION,
  })
  @ApiQuery({ name: 'query', required: true, schema: { type: 'string' } })
  @ApiQuery({
    name: 'top_k',
    required: false,
    schema: { type: 'integer', minimum: 1, default: 150 },
  })
  predictNeedsClassification(
    @CustomHeaders(new ZodValidationPipe(headersSchema)) headers: HeadersDto,
    @Query(new ValidationPipe({ transform: true, whitelist: true }))
    query: AiSearchPredictQueryDto,
  ): Promise<AiSearchPredictResponseDto> {
    return this.aiSearchService.predict(headers, query);
  }

  @Get('re-rank')
  @Version(V1_AND_LEGACY)
  @SetCdnCacheTTL(ONE_HOUR)
  @RequireCdnUrlMirrors()
  @ApiResponse({
    status: 200,
    description: 'Re-rank taxonomy hits after user-adjusted needs selection',
    type: AiSearchReRankResponseDto,
  })
  @ApiHeader({
    name: 'accept-language',
    schema: {
      default: 'en',
    },
  })
  @ApiHeader({
    name: 'x-tenant-id',
    required: true,
    description: X_TENANT_ID_HEADER_DESCRIPTION,
  })
  @ApiQuery({
    name: 'need_weights',
    required: true,
    description:
      'JSON string map of need weights (URL-encoded), e.g. {"HO-300":0.9,"IC-330":0.08}',
    schema: { type: 'string' },
  })
  @ApiQuery({
    name: 'top_k',
    required: false,
    schema: { type: 'integer', minimum: 1, default: 150 },
  })
  reRankNeedsClassification(
    @CustomHeaders(new ZodValidationPipe(headersSchema)) headers: HeadersDto,
    @Query(new ValidationPipe({ transform: true, whitelist: true }))
    query: AiSearchReRankQueryDto,
  ): Promise<AiSearchReRankResponseDto> {
    return this.aiSearchService.reRank(headers, {
      need_weights: this.parseNeedWeightsQuery(query.need_weights),
      top_k: query.top_k,
    });
  }

  /**
   * Records the usage counter once the search settles: `results` /
   * `zero_results` from the response, `error` when the promise rejects.
   */
  private async trackSearch(
    req: Request | undefined,
    searchType: SearchType,
    pending: Promise<SearchResponse>,
  ): Promise<SearchResponse> {
    const context = {
      tenantId: req?.tenantId,
      acceptLanguage: req?.headers?.['accept-language'],
    };
    try {
      const response = await pending;
      this.usageMetrics.recordSearchRequest(
        context,
        searchType,
        searchOutcomeFromHits(response.search?.hits),
      );
      return response;
    } catch (error) {
      this.usageMetrics.recordSearchRequest(context, searchType, 'error');
      throw error;
    }
  }

  private parseNeedWeightsQuery(
    rawNeedWeights: string,
  ): Record<string, number> {
    let parsed: unknown;

    try {
      parsed = JSON.parse(rawNeedWeights);
    } catch {
      throw new BadRequestException(
        'need_weights must be a valid JSON object string',
      );
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new BadRequestException(
        'need_weights must be a JSON object with number values',
      );
    }

    const entries = Object.entries(parsed as Record<string, unknown>);
    if (entries.length === 0) {
      throw new BadRequestException('need_weights must not be empty');
    }

    const result: Record<string, number> = {};
    for (const [key, value] of entries) {
      if (typeof key !== 'string' || key.trim().length === 0) {
        throw new BadRequestException(
          'need_weights keys must be non-empty strings',
        );
      }

      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new BadRequestException(
          'need_weights values must be finite numbers',
        );
      }

      result[key] = value;
    }

    return result;
  }
}
