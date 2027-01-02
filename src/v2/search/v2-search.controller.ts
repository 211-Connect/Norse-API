import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  UseGuards,
  Version,
} from '@nestjs/common';
import {
  ApiBody,
  ApiExcludeController,
  ApiQuery,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Request } from 'express';
import { CustomHeaders } from '../../common/decorators/CustomHeaders';
import {
  RequireCdnUrlMirrors,
  SetCdnCacheTTL,
} from '../../common/decorators/cdn-cache-ttl.decorator';
import { THIRTY_MINUTES } from '../../common/const/thirty-minutes';
import { ApiLocaleQuery, ApiTenantIdQuery } from '../../common/decorators';
import { HeadersDto } from '../../common/dto/headers.dto';
import { ArcjetGuard } from '../../common/guards/arcjet.guard';
import {
  UsageMetricsService,
  searchOutcomeFromHits,
} from '../../metrics/usage-metrics.service';
import { SearchEventService } from '../../analytics/v2/events/search-event.service';
import { V2SearchRequestBodyDto } from './dto/v2-search-request-body.dto';
import { V2RepeatedParamsGuard } from './v2-repeated-params.guard';
import { ParameterBadRequestException } from '../../common/errors/api-error';
import { V2SearchQueryPipe, v2SearchBodyPipe } from './v2-search-query.pipe';
import { ApiOldRequestNames, oldNamesSent } from './old-request-names';
import { V2SearchQueryDto } from './dto/v2-search-query.dto';
import {
  V2ErrorDto,
  V2SearchPinsResponseDto,
  V2SearchResponseDto,
} from './dto/v2-search-response.dto';
import { toSwitchDayAnswer } from './answer';
import { withOnlyNextQuestion } from './answer/next-question';
import { V2SearchAnswerDto } from './answer/answer.dto';
import { V2HeadersPipe } from './v2-headers.pipe';
import { GATEWAY_UNAVAILABLE } from '../../common/swagger/gateway-access';
import { V2SearchEnabledGuard } from './v2-search-enabled.guard';
import { V2UrlMirrorsGuard } from './v2-url-mirrors.guard';
import { V2SearchService } from './v2-search.service';
import { setSearchIdHeader } from '../../common/request-id/request-id';
import { SEARCH_RESPONSE_HEADERS } from '../../common/swagger/response-headers';
import { ApiSearchNavigationHeaders } from '../../analytics/v2/context/analytics-context.swagger';

const OK_DESCRIPTION =
  'The search answer. Page 1 still answers 200 when the classification fails (`model_version` is null, the emergency question can appear) or the embedding fails (keyword results only). When the classification or the embedding fails, a later page answers 503, unless all of its lists are read from saved ones or it has an emergency question.';
const BAD_REQUEST =
  'A query value failed validation, for example a missing or malformed `tenant_id`, a missing `locale` or one that is not exactly one supported code (`en`, not `en-US` and not a weighted list), `query` over 500 characters, `limit` outside 1 to 300, an unknown need code, an unknown `urgency`, an `x-api-version: 2` header, or, on POST only, a Content-Type other than application/json.';
const PAGE_NOT_READ =
  'A page after the first could not be read completely. Send the same request again. Page 1 answers 200 with the `partial_results` notice instead, and so does every page with an emergency question.';
const SEARCH_UNAVAILABLE = `${PAGE_NOT_READ} ${GATEWAY_UNAVAILABLE}`;
const PINS_UNAVAILABLE = `A search with a text could not read the need list. Send the same request again. ${GATEWAY_UNAVAILABLE}`;
const NOT_FOUND =
  'The route looks absent: the `V2_SEARCH_ENABLED` flag is not `true`.';

/**
 * Reached by `GET /v2/search` and `POST /v2/search` only: the path picks the
 * version (ISS-2496; Lucas, 2026-11-17). `x-api-version: 2` is a 400.
 *
 * Cache (Decisions 28 and 59): `GET` declares `V2_SEARCH_CDN_TTL`, and the
 * shared `CdnCacheControlInterceptor` writes the header. The service marks an
 * answer with an emergency question, or a failed check, as not storable
 * (`markNotStorable`), so it gets `no-store`. The body depends on the tenant
 * and the language, and a URL-keyed CDN ignores `Vary`: so every request
 * needs `tenant_id` and `locale` in the URL (`V2UrlMirrorsGuard`, 400 when
 * missing), and v2 reads them from the URL only (ADR 0039 Decision 34).
 * `@RequireCdnUrlMirrors()` stays as a second line: no-store without them.
 *
 * Kept out of the Swagger document while the shapes are a draft: the document
 * generates the frontend SDK, and a draft must not reach it. Remove
 * `@ApiExcludeController()` when the v2 ADR (ISS-2493) is accepted.
 */
/** ADR 0039 Question 11 (Lucas, 2026-11-18): a calm answer is cached 30 minutes, because the index and pins change fast. */
import {
  rankTraceFor,
  type RankTrace,
} from '../../search/internal/ranking/rank-trace';
export const V2_SEARCH_CDN_TTL = THIRTY_MINUTES;

const splitAnswerOptions = ({ debug, ...query }: V2SearchQueryDto) => {
  const step = query.clarify === 'step';
  const search = step ? { ...query, clarify: 'auto' as const } : query;
  return { debug, step, search: search as V2SearchQueryDto };
};

@ApiExcludeController()
@ApiTags('Search v2')
@Controller('search')
@ApiTenantIdQuery()
@ApiLocaleQuery()
export class V2SearchController {
  constructor(
    private readonly v2SearchService: V2SearchService,
    private readonly usageMetrics: UsageMetricsService,
    private readonly searchEvents: SearchEventService,
  ) {}

  @Get()
  @Version('2')
  @UseGuards(
    V2SearchEnabledGuard,
    V2UrlMirrorsGuard,
    ArcjetGuard,
    V2RepeatedParamsGuard,
  )
  @SetCdnCacheTTL(V2_SEARCH_CDN_TTL)
  @RequireCdnUrlMirrors()
  @ApiOperation({
    summary:
      'Search with intent and clarification questions, the emergency question first (draft)',
    description:
      'Hybrid search plus classification and a rules engine. Behind the ' +
      '`V2_SEARCH_ENABLED` flag; the request and response shapes are a draft ' +
      'until the v2 ADR (ISS-2493).',
  })
  @ApiResponse({
    status: 200,
    type: V2SearchAnswerDto,
    description: OK_DESCRIPTION,
    headers: SEARCH_RESPONSE_HEADERS,
  })
  @ApiResponse({ status: 400, type: V2ErrorDto, description: BAD_REQUEST })
  @ApiResponse({ status: 404, description: NOT_FOUND })
  @ApiResponse({
    status: 503,
    type: V2ErrorDto,
    description: SEARCH_UNAVAILABLE,
  })
  @ApiQuery({
    name: 'tenant_id',
    required: true,
    description:
      'Tenant UUID. v2 reads it from the URL only; the x-tenant-id header is not read (ADR 0039 Decision 34).',
  })
  @ApiQuery({
    name: 'locale',
    required: true,
    schema: { default: 'en' },
    description:
      'Required. Exactly one supported language code, for example `en` or `es`; a region tag (`en-US`) or a weighted list is a 400. v2 reads it from the URL only; the accept-language header is not read.',
  })
  @ApiOldRequestNames()
  @ApiSearchNavigationHeaders()
  async getResources(
    @CustomHeaders(new V2HeadersPipe()) headers: HeadersDto,
    @Query(new V2SearchQueryPipe())
    query: V2SearchQueryDto,
    @Req() req: Request,
  ): Promise<V2SearchAnswerDto> {
    setSearchIdHeader(req);
    const startedAt = Date.now();
    const { debug, step, search } = splitAnswerOptions(query);
    const rankTrace = rankTraceFor(debug);
    const full = await this.trackSearch(req, () =>
      this.v2SearchService.search({ headers, query: search, rankTrace }),
    );
    const response = step
      ? withOnlyNextQuestion(full, search, headers['accept-language'])
      : full;
    this.searchEvents.recordV2(req, {
      acceptLanguage: headers['accept-language'],
      query: search,
      response,
      startedAt,
    });
    return this.answerFor(response, search, debug, headers, req, rankTrace);
  }

  @Get('pins')
  @Version('2')
  @UseGuards(V2SearchEnabledGuard, V2UrlMirrorsGuard, ArcjetGuard)
  @SetCdnCacheTTL(V2_SEARCH_CDN_TTL)
  @RequireCdnUrlMirrors()
  @ApiOperation({
    summary: 'Map pins for a v2 search (draft)',
    description:
      'The locations of a v2 search independent of list pagination, up to ' +
      '10,000. Same membership as `GET /v2/search` (child taxonomy codes, ' +
      '`region`); urgency and clarify are ignored. The query text is ' +
      'classified, as in the list, so need boosts apply to the pins. `needs` ' +
      'rank and cut the pins as they do the list, and `need_tab` keeps only ' +
      'the members of that need tab. Matches without coordinates are left ' +
      'out. Behind the `V2_SEARCH_ENABLED` flag.',
  })
  @ApiResponse({ status: 200, type: V2SearchPinsResponseDto })
  @ApiResponse({ status: 400, type: V2ErrorDto, description: BAD_REQUEST })
  @ApiResponse({ status: 404, description: NOT_FOUND })
  @ApiResponse({
    status: 503,
    type: V2ErrorDto,
    description: PINS_UNAVAILABLE,
  })
  @ApiQuery({
    name: 'tenant_id',
    required: true,
    description:
      'Tenant UUID. v2 reads it from the URL only; the x-tenant-id header is not read (ADR 0039 Decision 34).',
  })
  @ApiQuery({
    name: 'locale',
    required: true,
    schema: { default: 'en' },
    description:
      'Required. Exactly one supported language code, for example `en` or `es`; a region tag (`en-US`) or a weighted list is a 400. v2 reads it from the URL only; the accept-language header is not read.',
  })
  @ApiOldRequestNames()
  getPins(
    @CustomHeaders(new V2HeadersPipe()) headers: HeadersDto,
    @Query(new V2SearchQueryPipe())
    query: V2SearchQueryDto,
  ): Promise<V2SearchPinsResponseDto> {
    return this.v2SearchService.pins({ headers, query });
  }

  @Post()
  @Version('2')
  @UseGuards(V2SearchEnabledGuard, V2UrlMirrorsGuard, ArcjetGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Search with a GeoJSON geometry body (draft)',
    description:
      'Same as `GET`, with the v1 POST body (`geometry`). Behind the ' +
      '`V2_SEARCH_ENABLED` flag; the shapes are a draft until the v2 ADR ' +
      '(ISS-2493).',
  })
  @ApiResponse({
    status: 200,
    type: V2SearchAnswerDto,
    description: OK_DESCRIPTION,
    headers: SEARCH_RESPONSE_HEADERS,
  })
  @ApiResponse({ status: 400, type: V2ErrorDto, description: BAD_REQUEST })
  @ApiResponse({ status: 404, description: NOT_FOUND })
  @ApiResponse({
    status: 503,
    type: V2ErrorDto,
    description: SEARCH_UNAVAILABLE,
  })
  @ApiQuery({
    name: 'tenant_id',
    required: true,
    description:
      'Tenant UUID. v2 reads it from the URL only; the x-tenant-id header is not read (ADR 0039 Decision 34).',
  })
  @ApiQuery({
    name: 'locale',
    required: true,
    schema: { default: 'en' },
    description:
      'Required. Exactly one supported language code, for example `en` or `es`; a region tag (`en-US`) or a weighted list is a 400. v2 reads it from the URL only; the accept-language header is not read.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        geometry: { type: 'object', description: 'GeoJSON geometry' },
      },
    },
  })
  @ApiOldRequestNames()
  async getResourcesPost(
    @CustomHeaders(new V2HeadersPipe()) headers: HeadersDto,
    @Query(new V2SearchQueryPipe())
    query: V2SearchQueryDto,
    @Body(v2SearchBodyPipe)
    body: V2SearchRequestBodyDto,
    @Req() req: Request,
  ): Promise<V2SearchAnswerDto> {
    const contentType = req.headers['content-type'];
    if (!contentType || !contentType.includes('application/json')) {
      const message = 'Content-Type must be application/json';
      throw new ParameterBadRequestException(message, [
        { parameter: 'content-type', code: 'unsupported_value', message },
      ]);
    }
    setSearchIdHeader(req);
    const { debug, step, search } = splitAnswerOptions(query);
    const rankTrace = rankTraceFor(debug);
    const full = await this.trackSearch(req, () =>
      this.v2SearchService.search({ headers, query: search, body, rankTrace }),
    );
    const response = step
      ? withOnlyNextQuestion(full, search, headers['accept-language'])
      : full;
    return this.answerFor(response, search, debug, headers, req, rankTrace);
  }

  private async answerFor(
    response: V2SearchResponseDto,
    { region, coords }: Partial<V2SearchQueryDto>,
    debug: V2SearchQueryDto['debug'],
    headers: HeadersDto,
    req: Request,
    rankTrace: RankTrace | undefined,
  ): Promise<V2SearchAnswerDto> {
    const lookup = await this.v2SearchService.selectedRegions(response, region);
    return toSwitchDayAnswer(response, {
      debug: debug === 'true',
      rankTrace,
      place: { region, coords, ...lookup },
      locale: headers['accept-language'],
      oldNames: oldNamesSent(req.query),
    });
  }

  // Same usage counter as v1's SearchController.trackSearch: once per request.
  private async trackSearch(
    req: Request,
    run: () => Promise<V2SearchResponseDto>,
  ): Promise<V2SearchResponseDto> {
    const context = {
      tenantId: req?.tenantId,
      acceptLanguage: req?.headers?.['accept-language'],
    };
    try {
      const response = await run();
      this.usageMetrics.recordSearchRequest(
        context,
        'v2',
        searchOutcomeFromHits(response.search?.hits),
      );
      return response;
    } catch (error) {
      this.usageMetrics.recordSearchRequest(context, 'v2', 'error');
      throw error;
    }
  }
}
