import type { AnalyticsRequestContext } from '../context/analytics-context';
import type { SearchResourcesQueryDto } from '../../../search/dto/search-query.dto';
import type { SearchSource } from '../../../search/dto/search-response.dto';
import type { V2SearchQueryDto } from '../../../v2/search/dto/v2-search-query.dto';
import type {
  V2IntentDto,
  V2IntentNeedDto,
  V2QuestionDto,
  V2SearchResponseDto,
} from '../../../v2/search/dto/v2-search-response.dto';

/**
 * The parts of the search requests and responses the `search` event reads,
 * picked from their DTOs: a renamed or retyped field breaks the build here.
 * The controllers pass the full DTOs; tests build only these fields.
 */

export type V1SearchEventQuery = Pick<
  SearchResourcesQueryDto,
  | 'query'
  | 'query_type'
  | 'query_label'
  | 'page'
  | 'limit'
  | 'coords'
  | 'distance'
  | 'region'
  | 'filters'
  | 'sort'
>;

/** The v1 result-panel filters as the request DTO types them: `{}` when the request has none. */
export type V1SearchFilters = SearchResourcesQueryDto['filters'];

export type V2SearchEventQuery = Pick<
  V2SearchQueryDto,
  | 'needs'
  | 'not_needed'
  | 'urgency'
  | 'crisis'
  | 'page'
  | 'limit'
  | 'coords'
  | 'distance'
  | 'region'
>;

export interface SearchEventHit {
  _source?: Pick<SearchSource, 'service_at_location_id'>;
}

export interface V1SearchEventResponse {
  search: { hits: { hits: SearchEventHit[] } };
}

export type V2SearchEventResponse = V1SearchEventResponse &
  Pick<
    V2SearchResponseDto,
    'model_version' | 'rules_version' | 'weak_match'
  > & {
    intent: Pick<V2IntentDto, 'query' | 'urgency'> & {
      needs: Pick<
        V2IntentNeedDto,
        'value' | 'state' | 'source' | 'confidence'
      >[];
    };
    clarification: {
      questions: Pick<V2QuestionDto, 'kind' | 'about' | 'placement'>[];
    };
  };

/** The location parameters `GET /search` and `GET /v2/search` share. */
export interface SearchPlaceInput {
  /** `[longitude, latitude]` as both query DTOs parse it. */
  coords?: readonly number[] | null;
  distance?: number | null;
  region?: string | readonly string[] | null;
}

/** Zip, city, county, county FIPS and state of a point: `userPlace`, and part of `place`. */
export interface GeocodedPlace {
  zip: string | null;
  city: string | null;
  county: string | null;
  countyFips: string | null;
  state: string | null;
}

/** The event's `place`: where help is wanted. */
export interface SearchPlace extends GeocodedPlace {
  mode: 'radius' | 'region';
  distance: number | null;
  cell: string | null;
}

/** What the event builders take from the request and its timing. */
export interface SearchEventRequest {
  /** `req.id`: also the event's `eventId`, `requestId` and `searchId`. */
  requestId: string;
  tenantId: string;
  context: AnalyticsRequestContext | undefined;
  /** `accept-language` as the search service read it. */
  acceptLanguage: string | undefined;
  page: number | undefined;
  limit: number | undefined;
  ts: Date;
  latencyMs: number;
  place: SearchPlace | null;
  /** Where the visitor is (from x-user-coords); null when unknown. */
  userPlace: GeocodedPlace | null;
}
