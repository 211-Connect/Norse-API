import { Injectable, Logger } from '@nestjs/common';
import type { Request } from 'express';

import { isFullV2Locale } from '../../../v2/rules/localize';
import { afterResponse } from '../../../common/http/after-response';
import { AnalyticsEventQueue } from '../queue/analytics-event-queue.service';
import { logAnalyticsEvent } from './analytics-event-log';
import { isNorseJob } from './norse-job';
import {
  FILTER_MAX_LENGTH,
  FILTERS_MAX,
  QUERY_LABEL_MAX_LENGTH,
} from '../../contract/analytics-event.constants';
import type {
  SearchEventHit,
  SearchEventRequest,
  SearchPlaceInput,
  V1SearchEventQuery,
  V1SearchEventResponse,
  V2SearchEventQuery,
  V2SearchEventResponse,
  V1SearchFilters,
} from './search-event.types';
import { SearchPlaceService } from './search-place.service';
import { questionMeaningOf } from '../../../v2/search/answer/questions';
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

  constructor(
    private readonly places: SearchPlaceService,
    private readonly queue: AnalyticsEventQueue,
  ) {}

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
          const event = build({ ...base, place, userPlace });
          logAnalyticsEvent(this.logger, event);
          this.queue.enqueue(event);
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
      queryLabel: categoryLabel(query),
      filters: facetFilters(query.filters),
      sort: query.sort,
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
      questions: response.clarification.questions.map(eventQuestionOf),
      resultCount: hits.length,
      weakMatch: response.weak_match,
      results: resultIds(hits),
    };
  }
}

/** `kind:about:level`, always three parts: `narrow:N-FOD:2`, `urgency::3`. */
function eventQuestionOf(
  question: V2SearchEventResponse['clarification']['questions'][number],
): string {
  const { kind, about, level } = questionMeaningOf(question);
  return [kind, about ?? '', level].join(':');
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

/**
 * The v1 result-panel filters (`filters[key]=value`, `key` a facet name such
 * as `languages`: the search adds the `facets.` field prefix itself) as
 * `key:value` (split on the first `:`), one entry per value, trimmed, sorted
 * and without repeats, so the same filters always give the same list. An empty
 * key or value is skipped; an entry is cut to FILTER_MAX_LENGTH and the list to
 * FILTERS_MAX, so a long caller value never fails the event.
 */
export function facetFilters(filters: V1SearchFilters): string[] {
  const entries = new Set<string>();
  for (const [key, value] of Object.entries(filters)) {
    const values = Array.isArray(value) ? value : [value];
    for (const v of values) {
      if (!key.trim() || !v.trim()) continue;
      entries.add(`${key.trim()}:${v.trim()}`.slice(0, FILTER_MAX_LENGTH));
    }
  }
  return [...entries].sort().slice(0, FILTERS_MAX);
}

/**
 * The name shown for the code of a taxonomy search; null on any other search,
 * whose words are in `query`. Anyone can type it into a URL, so it is cut to
 * QUERY_LABEL_MAX_LENGTH and loses NUL characters, which Postgres refuses.
 */
function categoryLabel(query: V1SearchEventQuery): string | null {
  if (query.query_type !== 'taxonomy') return null;
  const label = (query.query_label ?? '').replace(/\u0000/g, '').trim();
  return (
    label
      .slice(0, QUERY_LABEL_MAX_LENGTH)
      // Half of an emoji the cut went through.
      .replace(/[\uD800-\uDBFF]$/, '')
      .trim() || null
  );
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
    widgetId: context?.surface === 'widget' ? context.widgetId : null,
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
    queryLabel: null,
    filters: null,
    sort: null,
    cacheHits: null,
    latencyMs: Math.max(0, Math.round(request.latencyMs)),
  };
}
