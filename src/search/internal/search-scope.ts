import type { QueryDslQueryContainer } from '@elastic/elasticsearch/lib/api/types';
import { shardPreference } from 'src/common/elasticsearch/shard-preference';
import type { HybridSearchOptions } from '../hybrid-search.service';
import {
  organizationNameOf,
  SearchUtilsService,
} from '../search-utils.service';
import { buildHardTaxonomyScopeFilter } from './ranking/summed-score';
import { assertQueryLength } from './query-log';
import type { ResultList } from './relevance-cutoff/fused-cut';
import { SearchIdentity, searchFingerprint } from './search-fingerprint';

type FacetFilters = HybridSearchOptions['query']['filters'];

/** Where one search looks. The request alone decides it, and no step changes it. */
export type SearchScope = {
  tenantId: string;
  lang: string;
  queryStr: string;
  index: string;
  preference: string;
  identity: SearchIdentity;
  /** The list that the judges decide in full; absent for a list that the index pages. */
  list: ResultList | undefined;
  /** The search without its panel filters. A decided list is cut here. */
  wide: QueryDslQueryContainer[];
  /** `wide` with the panel filters and the needs of an open tab: what a page may show. */
  narrow: QueryDslQueryContainer[];
  /** Where the judges look: `wide` for a decided list, else `narrow`. */
  judged: QueryDslQueryContainer[];
  facetGroups: Record<string, QueryDslQueryContainer[]>;
};

/** A service is a member of a need area when `sune_needs` holds one of the area's sent codes (the `matched_needs` rule, without its tag-weight floor). */
export function needMemberFilter(picks: string[]): QueryDslQueryContainer {
  return { terms: { sune_needs: [...new Set(picks)] } };
}

export const tenantAndLangOf = (headers: HybridSearchOptions['headers']) => ({
  tenantId: headers['x-tenant-id'],
  lang: headers['accept-language'] || 'en',
});

export function queryTextOf({ query }: { query?: unknown }): string {
  const text = typeof query === 'string' ? query : String(query);
  assertQueryLength(text);
  return text;
}

function requestFilters(
  options: HybridSearchOptions,
  facets: FacetFilters,
  coords: number[] | undefined,
): QueryDslQueryContainer[] {
  const { query: q } = options;
  const { tenantId, lang } = tenantAndLangOf(options.headers);
  const organizationName = organizationNameOf(q);
  const topics = q.taxonomy ?? [];
  // buildFilters keeps the existing geo semantics: service_area "contains" AND
  // (within `distance` of location.point OR no location.point). In proximity
  // mode there is no top-level "contains", and a listing with no point needs
  // its service_area to contain the search point instead (ISS-2755). A true
  // "service_area OR location-close" would require combining those into a
  // `should` with minimum_should_match: 1 — intentionally NOT changed here.
  return [
    { term: { tenant_id: tenantId } },
    ...SearchUtilsService.buildFilters(
      facets,
      coords,
      q.distance,
      q.age,
      q.geo_type,
      options.body?.geometry,
      q.organization_id,
      options.area,
      'or-within-facet',
      organizationName && { name: organizationName, lang },
    ),
    ...(topics.length > 0
      ? [
          buildHardTaxonomyScopeFilter(topics, {
            includeChildren: true,
            anyCase: true,
          }),
        ]
      : []),
  ];
}

export function scopeOf(
  options: HybridSearchOptions,
  index: string,
): SearchScope {
  const { query: q } = options;
  const { tenantId, lang } = tenantAndLangOf(options.headers);
  const queryStr = queryTextOf(q);
  const list =
    queryStr.trim() && q.relevance_cutoff === 'on'
      ? (options.list ?? 'best')
      : undefined;
  const identity: SearchIdentity = {
    tenantId,
    lang,
    queryStr,
    filters: q.filters,
    taxonomies: q.taxonomy ?? [],
    coords: q.coords,
    distance: q.distance,
    age: q.age,
    geoType: q.geo_type,
    organizationId: q.organization_id,
    organizationName: organizationNameOf(q),
    geometry: options.body?.geometry,
    area: options.area,
  };
  const members = (options.memberNeeds ?? []).map(needMemberFilter);
  const wide = [
    ...requestFilters(options, {}, q.coords),
    ...(list ? [] : members),
  ];
  const narrow = [...requestFilters(options, q.filters, q.coords), ...members];
  return {
    tenantId,
    lang,
    queryStr,
    index,
    preference: shardPreference(
      'hybrid',
      searchFingerprint({ ...identity, filters: {} }),
    ),
    identity,
    list,
    wide,
    narrow,
    judged: list ? wide : narrow,
    facetGroups: SearchUtilsService.buildFacetFilterGroups(
      q.filters,
      'or-within-facet',
    ),
  };
}

export const hasPanelFilters = ({ facetGroups }: SearchScope): boolean =>
  Object.values(facetGroups).flat().length > 0;

/**
 * Where crisis services are looked for: the search without its point, so that
 * a far crisis line counts. `served` keeps, for a point search, the services
 * whose area holds the point.
 */
export function crisisScopeOf(options: HybridSearchOptions): {
  filters: QueryDslQueryContainer[];
  served?: QueryDslQueryContainer;
} {
  const { query: q } = options;
  const { coords } = q;
  const filters = requestFilters(options, q.filters, undefined);
  const pointSearch =
    coords?.length === 2 &&
    q.geo_type !== 'proximity' &&
    !options.area?.regionIds.length;
  if (!pointSearch) return { filters };
  const [lon, lat] = coords.map(Number);
  return {
    filters,
    served: {
      bool: {
        minimum_should_match: 1,
        should: [
          {
            geo_shape: {
              service_area: {
                shape: { type: 'point', coordinates: [lon, lat] },
                relation: 'contains',
              },
            },
          },
          { bool: { must_not: { exists: { field: 'service_area' } } } },
        ],
      },
    },
  };
}
