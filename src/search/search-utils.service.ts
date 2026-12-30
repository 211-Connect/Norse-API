import { ParameterBadRequestException } from '../common/errors/api-error';
import {
  AggregationsStringTermsAggregate,
  AggregationsStringTermsBucketKeys,
  QueryDslIntervalsContainer,
  QueryDslQueryContainer,
  Sort,
  SortCombinations,
} from '@elastic/elasticsearch/lib/api/types';
import { SearchResourcesBodyDto } from './dto/search-body.dto';
import { DocumentFacets, SearchFacet } from './dto/search-response.dto';
import {
  Aggregations,
  LocationPointInput,
  RawResourceDocument,
  ShardsInfo,
} from './types';
import { FacetConfig, PinnedResourcesMode } from '../cms-config/types';
import { SearchResourcesQueryDto } from './dto/search-query.dto';
import { QueryType } from './search.service';
import { REGION_GEOMETRY_PATH, REGIONS_INDEX } from 'src/region/internal';
import { AreaFilter } from './internal/area/area-match';
import { SNOWBALL_ENGLISH_STOP_WORDS } from './internal/text-matching/function-words';

/**
 * Sortable field names per index. The two indices are built by separate
 * pipelines: `.raw` is a plain keyword, `.lc` a lowercase-normalized one, so
 * hybrid orders names case-insensitively and standard does not.
 */
export interface SortFieldNames {
  id: string;
  name: string;
  organizationName: string;
}

export type RelevanceMeaning = 'score' | 'proximity';

/**
 * How ticked values of one facet combine. 'and': every value must match (v1,
 * v1 hybrid). 'or-within-facet': any value matches, different facets still
 * AND (v2 search, decision 1A).
 */
export type FacetFilterMode = 'and' | 'or-within-facet';

export const STANDARD_SORT_FIELDS: SortFieldNames = {
  id: 'service_at_location_id.raw',
  name: 'name.raw',
  organizationName: 'organization.name.raw',
};

export const HYBRID_SORT_FIELDS: SortFieldNames = {
  id: 'service_at_location_id',
  name: 'name.lc',
  organizationName: 'organization.name.lc',
};

export const organizationNameOf = (query: object): string | undefined =>
  (query as { organization_name?: string }).organization_name;

export type OrganizationNameFilter = { name: string; lang: string };

/** The index analyzer of the organization names per dagster's hybrid mappings: it has no synonyms, unlike the search analyzer. */
const nameIndexAnalyzer = (lang: string): string =>
  lang.toLowerCase() === 'en' ? 'english_text' : 'default';

const SMALL_WORDS: ReadonlySet<string> = new Set(SNOWBALL_ENGLISH_STOP_WORDS);

const andSpellings = (name: string): string[] => [
  ...new Set([
    name,
    name.replace(/\s+and\s+/gi, ' & '),
    name.replace(/(?<=[^\s&])\s*&\s*(?=[^\s&])/g, ' and '),
  ]),
];

const saintSpellings = (name: string): string[] => [
  ...new Set([
    name,
    name.replace(/\bsaint\b/gi, 'St'),
    name.replace(/\bst\b\.?\s*/gi, 'Saint ').trim(),
  ]),
];

const APOSTROPHES = "'’‘＇";
const LETTERS = '[\\p{L}\\p{M}\\p{N}\\p{Cf}_]';

/** The word boundaries of the index's `standard` tokenizer. */
const INDEX_WORDS = new RegExp(
  `${LETTERS}+(?:(?:(?<=\\p{L})[${APOSTROPHES}.:·](?=\\p{L})|(?<=\\p{N})[${APOSTROPHES}.,;](?=\\p{N}))${LETTERS}+)*`,
  'gu',
);
const POSSESSIVE_ENDING = new RegExp(`[${APOSTROPHES}]s$`, 'iu');
const APOSTROPHE = new RegExp(`[${APOSTROPHES}]`, 'g');
const LATIN_WORD = new RegExp(
  `^[\\p{Script=Latin}\\p{M}\\p{N}\\p{Cf}_${APOSTROPHES}.,;:·]+$`,
  'u',
);

const DOTTED_INITIALS = /^(?:\p{L}\p{M}*\.)+\p{L}\p{M}*$/u;
const BETWEEN_LETTERS = /(?<=\p{L}\p{M}*)(?=[\p{L}\u200c])/gu;

/** 'YWCA' and 'Y.W.C.A' get the same pattern, which allows a period between any two letters. */
const wordPattern = (word: string): string => {
  const base = word.replace(POSSESSIVE_ENDING, '');
  return (DOTTED_INITIALS.test(base) ? base.replace(/\./g, '') : base)
    .replace(/[.,;:·]/g, '\\$&')
    .replace(APOSTROPHE, `[${APOSTROPHES}]`)
    .replace(BETWEEN_LETTERS, '\\.?');
};

const wordWithPossessive = (word: string): QueryDslIntervalsContainer => {
  if (!LATIN_WORD.test(word))
    return { match: { query: word, max_gaps: 0, ordered: true } };
  return {
    regexp: { pattern: `${wordPattern(word)}([${APOSTROPHES}]s)?` },
  };
};

/**
 * The words together and in order, each with or without a possessive ending, for fields whose analyzer keeps it.
 * One regexp per word: Elasticsearch expands an `any_of` per word into every combination and fails on long names.
 */
const phraseWithPossessives = (
  words: string[],
  maxGaps = 0,
): QueryDslIntervalsContainer => ({
  all_of: {
    ordered: true,
    max_gaps: maxGaps,
    intervals: words.map(wordWithPossessive),
  },
});

export class SearchUtilsService {
  static readonly FIELDS_TO_QUERY: string[] = [
    'name',
    'description',
    'summary',
    'service.name',
    'service.alternate_name',
    'service.description',
    'service.summary',
    'location.name',
    'location.alternate_name',
    'location.description',
    'location.summary',
    'organization.name',
    'organization.alternate_name',
    'organization.description',
    'organization.summary',
  ];

  static buildFacetFilterGroups(
    facets: Record<string, string | string[]>,
    facetMode: FacetFilterMode = 'and',
  ): Record<string, QueryDslQueryContainer[]> {
    const groups: Record<string, QueryDslQueryContainer[]> = {};

    for (const [key, value] of Object.entries(facets || {})) {
      const localeField = `${SearchUtilsService.FACETS_FIELD_PREFIX}${key}.keyword`;
      const enField = `${SearchUtilsService.FACETS_EN_FIELD_PREFIX}${key}.keyword`;

      const values = Array.isArray(value) ? value : [value];

      const valueTerms = (item: string): QueryDslQueryContainer[] => [
        { term: { [localeField]: item } },
        { term: { [enField]: item } },
      ];

      if (facetMode === 'or-within-facet') {
        groups[key] =
          values.length > 0
            ? [
                {
                  bool: {
                    should: values.flatMap(valueTerms),
                    minimum_should_match: 1,
                  },
                },
              ]
            : [];
        continue;
      }

      groups[key] = values.map((item) => ({
        bool: { should: valueTerms(item), minimum_should_match: 1 },
      }));
    }

    return groups;
  }

  static buildFacetFilters(
    facets: Record<string, string | string[]>,
    facetMode: FacetFilterMode = 'and',
  ): QueryDslQueryContainer[] {
    return Object.values(
      SearchUtilsService.buildFacetFilterGroups(facets, facetMode),
    ).flat();
  }

  /**
   * organization.name is handled exclusively via the name tier (phrase/exact/
   * prefix on .clean/.lc). organization.description is mission-statement prose
   * that matches unrelated need tokens. Both are excluded from the recall
   * fallback so they don't leak noise at token level. Shared by the v2 recall
   * clause and the word-rarity document count, so the two cannot drift.
   */
  static readonly GENERAL_RECALL_FIELDS: string[] =
    SearchUtilsService.FIELDS_TO_QUERY.filter(
      (f) => f !== 'organization.name' && f !== 'organization.description',
    );

  static readonly V2_GENERAL_RECALL_FIELDS: string[] = [
    ...SearchUtilsService.GENERAL_RECALL_FIELDS,
    'service.eligibility',
  ];

  static readonly NESTED_FIELDS_TO_QUERY: string[] = [
    'taxonomies.name',
    'taxonomies.description',
  ];

  private static readonly FACETS_FIELD_PREFIX = 'facets.';
  private static readonly FACETS_EN_FIELD_PREFIX = 'facets_en.';
  private static readonly TAXONOMY_NAMES_PREFIX = 'taxonomy_names.';
  private static readonly FACETS_LIMIT = 100;
  private static readonly FACET_SCOPE_PREFIX = 'scope_';

  /**
   * The exact words always match, with or without a possessive. On English, `english_text` widens that to other
   * word endings ('Food Banks' finds 'Food Bank'). It drops small words, so those must also be among the exact words.
   */
  static buildOrganizationNameFilter({
    name,
    lang,
  }: OrganizationNameFilter): QueryDslQueryContainer {
    const analyzer = nameIndexAnalyzer(lang);
    const otherEndings = (
      query: string,
      words: string[],
    ): QueryDslQueryContainer => ({
      bool: {
        must: [
          { match_phrase: { 'organization.name': { query, analyzer } } },
          ...words
            .map((word) => word.toLowerCase())
            .filter((word) => SMALL_WORDS.has(word))
            .map((word) => ({ match: { 'organization.name.clean': word } })),
        ],
      },
    });
    const alternateIntervals = (words: string[]): QueryDslQueryContainer[] => {
      const held =
        analyzer === 'english_text'
          ? words.filter((word) => !SMALL_WORDS.has(word.toLowerCase()))
          : words;
      if (!held.length) return [];
      const phrase = phraseWithPossessives(held, words.length - held.length);
      return [{ intervals: { 'organization.alternate_name': phrase } }];
    };
    const clauses = (spelling: string): QueryDslQueryContainer[] => {
      const words = spelling.match(INDEX_WORDS);
      if (!words) return [];
      const phrase = phraseWithPossessives(words);
      return [
        { intervals: { 'organization.name.clean': phrase } },
        ...alternateIntervals(words),
        ...(analyzer === 'english_text'
          ? [
              {
                match_phrase: {
                  'organization.alternate_name': { query: spelling, analyzer },
                },
              },
              otherEndings(spelling, words),
            ]
          : []),
      ];
    };
    const should = andSpellings(name.trim().replace(/^the\s+/i, ''))
      .flatMap(saintSpellings)
      .flatMap(clauses);
    if (should.length === 0) return { match_none: {} };
    return { bool: { should, minimum_should_match: 1 } };
  }

  static buildFilters(
    facets: Record<string, string | string[]>,
    coords: number[] | undefined,
    distance: number,
    age: number | undefined,
    geoType: string | undefined,
    geometry: SearchResourcesBodyDto['geometry'],
    organizationId?: string,
    area?: AreaFilter,
    facetMode: FacetFilterMode = 'and',
    organizationName?: OrganizationNameFilter,
  ): QueryDslQueryContainer[] {
    const filters: QueryDslQueryContainer[] = [];

    // Scope to a single organization by its stable id. Composes with every
    // query_type (standard + hybrid both build their filters here) and with
    // facet/geo/age filters, unlike an exclusive query_type would.
    if (organizationId) {
      filters.push({ term: { 'organization.id': organizationId } });
    }
    if (organizationName) {
      filters.push(
        SearchUtilsService.buildOrganizationNameFilter(organizationName),
      );
    }

    filters.push(...SearchUtilsService.buildFacetFilters(facets, facetMode));

    if (age !== undefined) {
      filters.push({
        bool: {
          must: [
            {
              bool: {
                should: [
                  { range: { minimum_age: { lte: age } } },
                  {
                    bool: {
                      must_not: { exists: { field: 'minimum_age' } },
                    },
                  },
                ],
                minimum_should_match: 1,
              },
            },
            {
              bool: {
                should: [
                  { range: { maximum_age: { gte: age } } },
                  {
                    bool: {
                      must_not: { exists: { field: 'maximum_age' } },
                    },
                  },
                ],
                minimum_should_match: 1,
              },
            },
          ],
        },
      });
    }

    // An area search replaces every point/boundary rule below.
    if (area?.regionIds.length) {
      filters.push(SearchUtilsService.buildRegionFilter(area));
      return filters;
    }

    if (geoType === 'boundary') {
      if (!geometry) {
        throw ParameterBadRequestException.naming(
          'geometry',
          'invalid_value',
          'Geometry is required for boundary search',
        );
      }

      filters.push({
        geo_shape: {
          service_area: {
            shape: geometry,
            relation: 'intersects',
          },
        },
      });

      return filters;
    }

    if (coords) {
      const [lon, lat] = coords.map(Number);

      // proximity opts out of service_area containment; radius filter only.
      if (geoType !== 'proximity') {
        filters.push({
          geo_shape: {
            service_area: {
              shape: {
                type: 'point',
                coordinates: [lon, lat],
              },
              relation: 'contains',
            },
          },
        });
      }

      if (distance > 0) {
        // A listing with no map point can't be measured against the radius.
        // Default mode already requires its service area to contain the search
        // point (above), so it passes here. Proximity mode skips that test, so
        // the point-less branch carries it itself; otherwise a point-less
        // listing from anywhere in the tenant matched every proximity search
        // (ISS-2755).
        const lackingCoordinates: QueryDslQueryContainer = {
          bool: {
            must_not: { exists: { field: 'location.point' } },
            ...(geoType === 'proximity' && {
              filter: {
                geo_shape: {
                  service_area: {
                    shape: { type: 'point', coordinates: [lon, lat] },
                    relation: 'contains',
                  },
                },
              },
            }),
          },
        };

        filters.push({
          bool: {
            should: [
              {
                bool: {
                  must: [
                    { exists: { field: 'location.point' } },
                    {
                      geo_distance: {
                        distance: `${distance}miles`,
                        'location.point': { lon: coords[0], lat: coords[1] },
                      },
                    },
                  ],
                },
              },
              lackingCoordinates,
            ],
          },
        });
      }
    }

    return filters;
  }

  /**
   * Matches resources in any of the Regions — see docs/area-search.md:
   *
   * - its `service_area` overlaps a Region, or its location is inside one;
   * - with `area.distance` > 0, also its location (`radiusMatch: located`) or
   *   its `service_area` (`serving`) inside a Region grown by that many miles;
   * - resources with neither a location nor a service_area, as
   *   `area.unlocated` says.
   *
   * ES reads each outline from the `regions` index by id (`indexed_shape`).
   * The grown outlines are sent inline: `SearchService` loaded them, cached by
   * Region and miles. A Region whose grown outline could not be built is
   * searched as its outline only.
   *
   * The service-area test uses each Region's core (`area.cores`, sent inline):
   * a service area must reach past the core's inset into the Region, so one
   * that only grazes the border no longer matches (ISS-2954). A Region
   * without a core uses its full outline. Locations and the radius use the
   * full outline.
   */
  static buildRegionFilter(area: AreaFilter): QueryDslQueryContainer {
    const inRegions = (field: 'location.point' | 'service_area') =>
      area.regionIds.map((id): QueryDslQueryContainer => ({
        geo_shape: {
          [field]: {
            indexed_shape: {
              index: REGIONS_INDEX,
              id,
              path: REGION_GEOMETRY_PATH,
            },
            relation: 'intersects',
          },
        },
      }));
    const overlapping = inRegions('service_area');
    const servingRegions = area.regionIds.map(
      (_, i): QueryDslQueryContainer => {
        const core = area.cores?.[i];
        return core
          ? {
              geo_shape: {
                service_area: { shape: core, relation: 'intersects' },
              },
            }
          : overlapping[i];
      },
    );
    const hasLocation = { exists: { field: 'location.point' } };
    const hasServiceArea = { exists: { field: 'service_area' } };

    const should: QueryDslQueryContainer[] = [
      ...inRegions('location.point'),
      ...servingRegions,
    ];

    if (area.distance > 0) {
      const field =
        area.radiusMatch === 'serving' ? 'service_area' : 'location.point';
      for (const shape of area.reach ?? []) {
        if (!shape) continue;
        should.push({
          geo_shape: { [field]: { shape, relation: 'intersects' } },
        });
      }
    }

    if (area.unlocated !== 'none') {
      should.push({
        bool: {
          must_not: [hasLocation, hasServiceArea],
          ...(area.unlocated === 'virtual' && {
            filter: [{ term: { 'location.physical_address.type': 'virtual' } }],
          }),
        },
      });
    }

    return { bool: { should, minimum_should_match: 1 } };
  }

  static getGeoDistanceSort(coords: number[]): SortCombinations {
    const [lon, lat] = coords;
    return {
      _geo_distance: {
        'location.point': { lon, lat },
        order: 'asc',
        unit: 'm',
        mode: 'min',
      },
    };
  }

  /**
   * Sort clause: leading tiers, then the requested ordering, then a unique
   * tiebreaker. Dropping either of the last two leaves ties resolved by Lucene
   * doc order, which is unstable between identical requests (regression
   * 6304ee1).
   */
  static buildSortClause(options: {
    fields: SortFieldNames;
    sortOption: SearchResourcesQueryDto['sort'];
    coords: number[] | undefined;
    leadingTiers?: SortCombinations[];
    relevanceMeans?: RelevanceMeaning;
  }): SortCombinations[] {
    const {
      fields,
      sortOption,
      coords,
      leadingTiers = [],
      relevanceMeans = 'score',
    } = options;

    const asc = (field: string): SortCombinations => ({
      [field]: { order: 'asc' },
    });

    const relevanceTiers = (): SortCombinations[] => {
      if (relevanceMeans === 'proximity') {
        return coords ? [this.getGeoDistanceSort(coords)] : [];
      }

      return ['_score'];
    };

    const orderingTiers = (): SortCombinations[] => {
      switch (sortOption) {
        case 'distance':
          // No coords: fall back to relevance, not the name sort below (ISS-1367).
          return coords ? [this.getGeoDistanceSort(coords)] : ['_score'];

        case 'name':
          return [asc(fields.name)];

        case 'organization':
          return [asc(fields.organizationName), asc(fields.name)];

        case 'relevance':
        default:
          return relevanceTiers();
      }
    };

    return [...leadingTiers, ...orderingTiers(), asc(fields.id)];
  }

  static resolvePinnedResourcesMode(
    searchConfig: { pinned_resources_mode?: PinnedResourcesMode } | undefined,
  ): PinnedResourcesMode {
    const mode = searchConfig?.pinned_resources_mode;
    const validModes: PinnedResourcesMode[] = ['ignore', 'boost', 'top'];
    return validModes.includes(mode) ? mode : 'boost';
  }

  static buildSort(
    coords: number[] | undefined,
    sortOption: SearchResourcesQueryDto['sort'],
    queryType: QueryType,
    pinnedMode?: PinnedResourcesMode,
  ): Sort {
    return this.buildSortClause({
      fields: STANDARD_SORT_FIELDS,
      sortOption,
      coords,
      leadingTiers: pinnedMode === 'ignore' ? [] : [{ priority: 'desc' }],
      // Taxonomy matching is binary, so `_score` carries no signal; nearest
      // first is what relevance means there.
      relevanceMeans: queryType === 'taxonomy' ? 'proximity' : 'score',
    });
  }

  static haversineDistanceMiles(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number,
  ): number {
    const R = 3958.8; // Earth radius in miles
    const toRad = (deg: number) => (deg * Math.PI) / 180;

    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);

    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;

    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  /**
   * Parse a location.point value from an ES document _source into
   * { lat, lon } or null. Handles objects, arrays, and "lat,lon" strings.
   */
  static parseLocationPoint(
    point: LocationPointInput,
  ): { lat: number; lon: number } | null {
    if (!point) return null;

    if (typeof point === 'object' && 'coordinates' in point) {
      return SearchUtilsService.parseLocationPoint(point.coordinates);
    }

    if (typeof point === 'object' && !Array.isArray(point)) {
      const lat = Number(point.lat);
      const lon = Number(point.lon);
      if (!isNaN(lat) && !isNaN(lon)) return { lat, lon };
    }

    if (Array.isArray(point) && point.length === 2) {
      // ES convention: [lon, lat]
      const lon = Number(point[0]);
      const lat = Number(point[1]);
      if (!isNaN(lat) && !isNaN(lon)) return { lat, lon };
    }

    if (typeof point === 'string') {
      const parts = point.split(',').map(Number);
      if (parts.length === 2 && parts.every((n) => !isNaN(n))) {
        return { lat: parts[0], lon: parts[1] };
      }
    }

    return null;
  }

  static buildFacetAggregations(
    tenantFacets: FacetConfig[],
    locale: string,
  ): Aggregations {
    const aggregations: Aggregations = {};

    for (const f of tenantFacets) {
      const key = f.facet;

      aggregations[key] = {
        terms: {
          field: `${SearchUtilsService.FACETS_FIELD_PREFIX}${key}.keyword`,
          size: SearchUtilsService.FACETS_LIMIT,
        },
      };

      if (locale !== 'en') {
        aggregations[`${key}_en`] = {
          terms: {
            field: `${SearchUtilsService.FACETS_EN_FIELD_PREFIX}${key}.keyword`,
            size: SearchUtilsService.FACETS_LIMIT,
          },
        };
      }

      const labelFieldBase = `${SearchUtilsService.TAXONOMY_NAMES_PREFIX}${key}`;

      aggregations[`label_${key}_en`] = {
        terms: {
          field: `${labelFieldBase}.en.keyword`,
          size: 1,
        },
      };

      if (locale !== 'en') {
        aggregations[`label_${key}_${locale}`] = {
          terms: {
            field: `${labelFieldBase}.${locale}.keyword`,
            size: 1,
          },
        };
      }
    }

    return aggregations;
  }

  static buildScopedFacetAggregations(
    tenantFacets: FacetConfig[],
    locale: string,
    groups: Record<string, QueryDslQueryContainer[]>,
  ): Aggregations {
    const aggregations: Aggregations = {};

    for (const f of tenantFacets) {
      const others = Object.entries(groups)
        .filter(([key]) => key !== f.facet)
        .flatMap(([, clauses]) => clauses);

      aggregations[`${SearchUtilsService.FACET_SCOPE_PREFIX}${f.facet}`] = {
        filter: { bool: { filter: others } },
        aggs: SearchUtilsService.buildFacetAggregations([f], locale),
      };
    }

    return aggregations;
  }

  static normalizeDocFacets(
    source: RawResourceDocument,
    locale: string,
  ): DocumentFacets {
    const rawFacets = source?.facets ?? {};
    const en = source?.facets_en ?? {};

    const localized: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(rawFacets)) {
      if (typeof v === 'string' || Array.isArray(v)) {
        localized[k] = v;
      }
    }

    const keys = new Set<string>([
      ...Object.keys(localized),
      ...Object.keys(en),
    ]);

    const out: DocumentFacets = {};

    const toArray = (v: string | string[] | null | undefined): string[] => {
      if (v == null) return [];
      return Array.isArray(v) ? v.map(String) : [String(v)];
    };

    for (const k of keys) {
      const locVal = localized[k];
      const enVal = en[k];

      if (locale === 'en') {
        const vals = locVal ? toArray(locVal) : enVal ? toArray(enVal) : [];
        if (vals.length > 0) {
          out[k] = { en: vals };
        }
      } else {
        const entry: Record<string, string[]> = {};
        if (enVal) {
          const arr = toArray(enVal);
          if (arr.length > 0) entry.en = arr;
        }
        if (locVal) {
          const arr = toArray(locVal);
          if (arr.length > 0) entry[locale] = arr;
        }
        if (Object.keys(entry).length > 0) {
          out[k] = entry;
        }
      }
    }

    return out;
  }

  static transformAggregations(
    tenantFacets: FacetConfig[],
    allAggregations:
      Record<string, AggregationsStringTermsAggregate> | undefined,
    locale: string,
  ): SearchFacet[] {
    const result: SearchFacet[] = [];

    for (const f of tenantFacets) {
      const key = f.facet;
      const aggregations =
        (allAggregations?.[
          `${SearchUtilsService.FACET_SCOPE_PREFIX}${key}`
        ] as unknown as typeof allAggregations) ?? allAggregations;

      const labelEn = SearchUtilsService.getLabelFromAgg(
        aggregations,
        `label_${key}_en`,
        f.name,
      );

      const localeLabel =
        locale !== 'en'
          ? SearchUtilsService.getLabelFromAgg(
              aggregations,
              `label_${key}_${locale}`,
              labelEn,
            )
          : labelEn;

      const name = { en: labelEn, locale: localeLabel };

      const primaryBuckets = SearchUtilsService.getBuckets(
        aggregations,
        locale === 'en' ? key : `${key}_en`,
      );
      const localeBuckets =
        locale !== 'en' ? SearchUtilsService.getBuckets(aggregations, key) : [];

      const values = primaryBuckets.map((b, i) => ({
        en: b.key,
        locale: locale !== 'en' ? (localeBuckets[i]?.key ?? b.key) : b.key,
        doc_count: b.doc_count,
      }));

      if (values.length > 0) {
        result.push({ key, name, values });
      }
    }

    return result;
  }

  static mergeShardsInfo(a: ShardsInfo, b: ShardsInfo): ShardsInfo {
    return {
      total: a.total + b.total,
      successful: a.successful + b.successful,
      skipped: a.skipped + b.skipped,
      failed: a.failed + b.failed,
    };
  }

  private static getLabelFromAgg(
    aggregations: Record<string, AggregationsStringTermsAggregate> | undefined,
    aggName: string,
    fallback: string,
  ): string {
    const agg = aggregations?.[aggName];
    const bucket = Array.isArray(agg?.buckets) ? agg.buckets[0] : null;
    return bucket?.key ? String(bucket.key) : fallback;
  }

  private static getBuckets(
    aggregations: Record<string, AggregationsStringTermsAggregate> | undefined,
    aggName: string,
  ): Array<{ key: string; doc_count: number }> {
    const agg = aggregations?.[aggName];
    const buckets = agg?.buckets;
    if (!buckets) return [];
    const arr = Array.isArray(buckets)
      ? buckets
      : Object.values(
          buckets as Record<string, AggregationsStringTermsBucketKeys>,
        );
    return arr.map((b) => ({ key: String(b.key), doc_count: b.doc_count }));
  }
}
