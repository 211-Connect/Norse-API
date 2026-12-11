import { Injectable, Logger } from '@nestjs/common';
import type { Request } from 'express';

import { SearchFromApiEventDto } from '../../contract/dto/search-event.dto';
import { isFullV2Locale } from '../../../v2/rules/localize';
import { afterResponse } from '../../../common/http/after-response';
import { logAnalyticsEvent } from './analytics-event-log';
import { NORSE_CONTEXT_HEADERS } from '../context/analytics-context';
import type {
  SearchEventHit,
  SearchEventRequest,
  SearchPlaceInput,
  V1SearchEventQuery,
  V1SearchEventResponse,
  V2SearchEventQuery,
  V2SearchEventResponse,
} from './search-event.types';
import { SearchPlaceService } from './search-place.service';
import { marksOf } from '../../../v2/search/needs-marks';

export interface RecordSearchArgs<Q, R> {
  acceptLanguage: string | undefined;
  query: Q;
  response: R;
  /** `Date.now()` when the controller started the search. */
  startedAt: number;
}

/**
 * The `search` event of `GET /search` and `GET /v2/search`, recorded by the
 * controllers once the search has answered. Geocoding and logging run after
 * the response and never fail the request; the places come from
 * SearchPlaceService.
 */
@Injectable()
export class SearchEventService {
  private readonly logger = new Logger(SearchEventService.name);

  constructor(private readonly places: SearchPlaceService) {}

  recordV1(
    req: Request,
    args: RecordSearchArgs<V1SearchEventQuery, V1SearchEventResponse>,
  ): void {
    this.record(req, args, (request) =>
      this.buildV1(request, args.query, args.response),
    );
  }

  recordV2(
    req: Request,
    args: RecordSearchArgs<V2SearchEventQuery, V2SearchEventResponse>,
  ): void {
    this.record(req, args, (request) =>
      this.buildV2(
        request,
        args.query,
        args.response,
        // The same rule V2SearchService applies to the same header.
        !isFullV2Locale(args.acceptLanguage || 'en'),
      ),
    );
  }

  private record(
    req: Request,
    args: RecordSearchArgs<
      SearchPlaceInput & { page?: number; limit?: number },
      unknown
    >,
    build: (request: SearchEventRequest) => Record<string, unknown>,
  ): void {
    try {
      if (isNorseJob(req)) return;
      const ts = new Date();
      const base: Omit<SearchEventRequest, 'place' | 'userPlace'> = {
        requestId: String(req.id),
        tenantId: req.tenantId,
        context: req.analyticsContext,
        acceptLanguage: args.acceptLanguage,
        page: args.query.page,
        limit: args.query.limit,
        ts,
        latencyMs: ts.getTime() - args.startedAt,
      };
      afterResponse(req, async () => {
        try {
          const userCoords = req.analyticsContext?.userCoords;
          const [place, userPlace] = await Promise.all([
            this.places.place(args.query),
            userCoords ? this.places.userPlace(userCoords) : null,
          ]);
          logAnalyticsEvent(
            this.logger,
            SearchFromApiEventDto,
            build({ ...base, place, userPlace }),
          );
        } catch (error) {
          this.failed(error);
        }
      });
    } catch (error) {
      this.failed(error);
    }
  }

  private failed(error: unknown): void {
    this.logger.warn(`[analytics-event] search event failed: ${String(error)}`);
  }

  private buildV1(
    request: SearchEventRequest,
    query: V1SearchEventQuery,
    response: V1SearchEventResponse,
  ): Record<string, unknown> {
    const hits = response.search.hits.hits;
    return {
      ...commonSearchFields(request),
      apiVersion: 'v1',
      engine: query.query_type === 'hybrid' ? 'hybrid' : 'classic',
      modelVersion: null,
      rulesVersion: null,
      queryType: query.query_type ?? null,
      query:
        typeof query.query === 'string' && query.query.trim()
          ? query.query
          : null,
      limitedLocale: null,
      request: null,
      needs: [],
      urgency: null,
      questions: [],
      resultCount: hits.length,
      weakMatch: null,
      results: resultIds(hits),
    };
  }

  private buildV2(
    request: SearchEventRequest,
    query: V2SearchEventQuery,
    response: V2SearchEventResponse,
    limitedLocale: boolean,
  ): Record<string, unknown> {
    const hits = response.search.hits.hits;
    const { intent } = response;
    const urgency = intent.urgency;
    const marks = marksOf(query);
    return {
      ...commonSearchFields(request),
      apiVersion: 'v2',
      engine: 'v2',
      modelVersion: response.model_version,
      rulesVersion: response.rules_version,
      queryType: 'text',
      query: intent.query || null,
      limitedLocale,
      request: {
        needs: query.needs ?? [],
        passedNeeds: marks.notNeeded,
        urgency: marks.urgency ?? null,
      },
      needs: intent.needs.map((need) => ({
        code: need.value,
        state: need.state,
        source: need.source,
        ...(typeof need.confidence === 'number' && {
          confidence: need.confidence,
        }),
      })),
      urgency: urgency
        ? { value: urgency.value, source: urgency.source, state: urgency.state }
        : null,
      questions: response.clarification.questions.map(({ type }) => type),
      resultCount: hits.length,
      weakMatch: response.weak_match,
      results: resultIds(hits),
    };
  }
}

/**
 * A call through Norse's key (trusted `norse-web`) without `x-surface`: Norse
 * sends it on every visitor's request, so without it the call is one of
 * Norse's own jobs (landing page warm-up, hybrid config cache), not a person.
 */
function isNorseJob(req: Request): boolean {
  return (
    req.analyticsContext?.trusted === true &&
    !req.get?.(NORSE_CONTEXT_HEADERS.surface)
  );
}

/**
 * The event's `locale`: the language whose index the search read, from the
 * `accept-language` the search got (v2 puts its `locale` URL parameter there).
 *
 * Follows `languageIndexSuffix` (src/common/locales.ts), which picks the index;
 * change both together. Only the first language counts, the region is dropped
 * and a script is kept, so reports group `es-MX` with `es-US` but keep the two
 * Chinese scripts apart:
 *
 *   `es-MX,es;q=0.9` → `es`    `zh-Hant-TW` → `zh-hant`    none → `en`
 */
function searchLocale(acceptLanguage: string | undefined): string {
  const first = (acceptLanguage ?? '').split(',')[0].split(';')[0].trim();
  const [base, second] = first.toLowerCase().split(/[-_]/);
  if (!base) return 'en';
  return second?.length === 4 ? `${base}-${second}` : base;
}

/** serviceAtLocationId of the hits that carry one, in order. */
function resultIds(hits: SearchEventHit[]): string[] {
  return hits
    .map((hit) => hit._source?.service_at_location_id)
    .filter((id): id is string => !!id);
}

/** The fields v1 and v2 events share. */
function commonSearchFields(request: SearchEventRequest) {
  const context = request.context;
  return {
    event: 'search' as const,
    eventId: request.requestId,
    eventVersion: 1 as const,
    ts: request.ts.toISOString(),
    tenantId: request.tenantId,
    sessionId: context?.sessionId ?? null,
    surface: context?.surface ?? 'api',
    consumerId: context?.consumerId ?? null,
    searchId: request.requestId,
    requestId: request.requestId,
    parentRequestId: context?.parentRequestId ?? null,
    refinementType: context?.refinementType ?? null,
    widgetId: null,
    websiteId: context?.websiteId ?? null,
    utmSource: context?.utmSource ?? null,
    referrerHost: context?.referrerHost ?? null,
    botVerdict: context?.botVerdict ?? null,
    userPlace: request.userPlace,
    servedFrom: 'norse_api' as const,
    page: request.page ?? 1,
    limit: request.limit ?? 25,
    locale: searchLocale(request.acceptLanguage),
    place: request.place,
    filters: null,
    cacheHits: null,
    latencyMs: Math.max(0, Math.round(request.latencyMs)),
  };
}
