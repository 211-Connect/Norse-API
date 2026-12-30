import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import {
  isPartialElasticsearchResult,
  noteDegraded,
} from 'src/common/degraded/degraded-scope';
import { RequestCacheService } from 'src/common/services/cache/request-cache.service';
import { hashCacheKey } from 'src/common/lib/hash-cache-key';
import { MetricsService } from 'src/metrics/metrics.service';
import { RegionService, type NameSlices } from 'src/region/internal';
import type { EarlyTownSignals } from 'src/search/hybrid-search.service';
import { resolveHybridIndex } from 'src/search/internal/hybrid-index';
import {
  SPELL_COUNT_INDEX,
  WORD_RARITY_FIELDS,
} from 'src/search/internal/text-matching/word-rarity';
import {
  foldName,
  confirmedPlaces,
  isStreet,
  misspelledTown,
  nameEvidence,
  PlaceName,
  possiblePlaces,
  queryWords,
  resolveTown,
  toCandidate,
  townSlices,
  TownResolution,
  wordsFromHouseNumber,
  withoutTrailingLeads,
} from './detect';

export const TENANT_STATES_TTL_MS = 60 * 60 * 1000;
export const NAMED_IN_TTL_MS = 60 * 60 * 1000;
export const STREET_TTL_MS = 24 * 60 * 60 * 1000;
export const TENANT_STATE_MIN_SHARE = 0.01;
const STATE_FIELD = 'location.physical_address.state';
const STREET_FIELD = 'location.physical_address.address_1';
const CITY_FIELD = 'location.physical_address.city';
const MAX_STATES = 10;
const MAX_CITIES = 5000;

export interface TownRun {
  /** The places the text may name, from names alone. Never rejects; a failure answers none. */
  quick: Promise<PlaceName[]>;
  /** The places to read the text without, once the word counts are in. Never rejects; a failure answers none. */
  places: Promise<PlaceName[]>;
  /** The full answer: apply, offer or none. It waits for the early retrieval counts. */
  outcome: Promise<TownResolution & { failed?: true }>;
}

export interface TenantPlaces {
  states: string[];
  cityDocs: Map<string, number>;
}

interface StatesAggregation {
  timed_out?: boolean;
  _shards?: { failed?: number };
  hits: { total?: number | { value: number } };
  aggregations?: {
    states?: { buckets: { key: string; doc_count: number }[] };
    cities?: { buckets: { key: string; doc_count: number }[] };
  };
}

@Injectable()
export class TypedTownService {
  private readonly logger = new Logger(TypedTownService.name);
  private readonly statesByTenant = new Map<
    string,
    { places: TenantPlaces; at: number }
  >();

  constructor(
    private readonly elasticsearch: ElasticsearchService,
    private readonly cache: RequestCacheService,
    private readonly metrics: MetricsService,
    private readonly regions: RegionService,
  ) {}

  /** States that hold at least 1% of the tenant's documents, and the tenant documents per folded city name. A failure throws and is not cached. */
  async tenantPlaces(tenantId: string, lang: string): Promise<TenantPlaces> {
    const cached = this.statesByTenant.get(tenantId);
    if (cached && Date.now() - cached.at < TENANT_STATES_TTL_MS) {
      return cached.places;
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
            cities: { terms: { field: CITY_FIELD, size: MAX_CITIES } },
          },
        }),
    )) as unknown as StatesAggregation;
    const total =
      typeof response.hits.total === 'number'
        ? response.hits.total
        : (response.hits.total?.value ?? 0);
    const buckets = response.aggregations?.states?.buckets;
    const cityBuckets = response.aggregations?.cities?.buckets;
    if (
      response.timed_out ||
      (response._shards?.failed ?? 0) > 0 ||
      total <= 0 ||
      !buckets?.length ||
      !cityBuckets
    ) {
      throw new Error('Tenant places unreadable');
    }
    const stateDocs = new Map<string, number>();
    for (const { key, doc_count } of buckets) {
      const state = key.trim();
      if (state === '') continue;
      stateDocs.set(state, (stateDocs.get(state) ?? 0) + doc_count);
    }
    const states = [...stateDocs]
      .filter(([, docs]) => docs >= total * TENANT_STATE_MIN_SHARE)
      .map(([state]) => state);
    const cityDocs = new Map<string, number>();
    for (const { key, doc_count } of cityBuckets) {
      const city = foldName(key);
      cityDocs.set(city, (cityDocs.get(city) ?? 0) + doc_count);
    }
    const places = { states, cityDocs };
    this.statesByTenant.set(tenantId, { places, at: Date.now() });
    return places;
  }

  private namedIn(slices: NameSlices, states: string[]) {
    const digest = createHash('sha1')
      .update(JSON.stringify([slices.names, slices.zips, [...states].sort()]))
      .digest('hex');
    return this.cache.getOrSet(
      `typed-town:named-in:${digest}`,
      () => this.regions.namedIn(slices, states),
      NAMED_IN_TTL_MS,
    );
  }

  private async candidatesFor(slices: NameSlices, states: string[]) {
    return (await this.namedIn(slices, states)).map(({ region, names }) =>
      toCandidate(region, names),
    );
  }

  /** The places of a town the words misspell, as an offer: the area is not changed. */
  private async offerMisspelled(
    words: string[],
    { states, cityDocs }: TenantPlaces,
    wordDocs: Readonly<Record<string, number>> | null,
  ): Promise<TownResolution> {
    const misspelling = misspelledTown(words, cityDocs, wordDocs);
    if (!misspelling) return { kind: 'none' };
    const { typed, town } = misspelling;
    const townWords = queryWords(town);
    const found = resolveTown(
      townWords,
      await this.candidatesFor(townSlices(townWords), states),
      () => ({ kind: 'town', cityDocs: cityDocs.get(town) ?? 0 }),
    );
    if (found.kind === 'none') return found;
    const places = found.kind === 'apply' ? [found] : found.options;
    return {
      kind: 'offer',
      reason: 'weak_match',
      options: places.map(({ region }) => ({ region, matched_text: typed })),
    };
  }

  private async hasStreetBefore(
    words: readonly string[],
    matchedText: string,
    lang: string,
  ): Promise<boolean> {
    const span = withoutTrailingLeads(
      wordsFromHouseNumber(words, matchedText),
      lang,
    );
    if (span.length === 0) return false;
    try {
      return await this.cache.getOrSet(
        `typed-town:street:${hashCacheKey(span.slice(1))}`,
        () => this.readIsStreet(span),
        STREET_TTL_MS,
      );
    } catch (error) {
      this.logger.warn(
        `Street words unreadable: ${(error as Error)?.name ?? 'error'}`,
      );
      noteDegraded();
      return false;
    }
  }

  private async readIsStreet(span: readonly string[]): Promise<boolean> {
    const words = [...new Set(span.slice(1))];
    const filters = Object.fromEntries(
      words.flatMap((query) => [
        [`address:${query}`, { match: { [STREET_FIELD]: query } }],
        [
          `text:${query}`,
          { multi_match: { query, fields: WORD_RARITY_FIELDS } },
        ],
      ]),
    );
    const response = await this.metrics.observeDownstream(
      'elasticsearch',
      'typed_town_street',
      () =>
        this.elasticsearch.search({
          index: SPELL_COUNT_INDEX,
          size: 0,
          track_total_hits: false,
          aggs: { words: { filters: { filters } } },
        }),
    );
    const buckets = (
      response.aggregations?.words as
        { buckets?: Record<string, { doc_count: number }> } | undefined
    )?.buckets;
    if (isPartialElasticsearchResult(response) || !buckets) {
      throw new Error('Street word counts unreadable');
    }
    return isStreet(
      span,
      new Map(
        words.map((word) => [
          word,
          {
            address: buckets[`address:${word}`].doc_count,
            text: buckets[`text:${word}`].doc_count,
          },
        ]),
      ),
    );
  }

  /**
   * Starts the lookup of the town the text names, once. `quick` comes from
   * names alone, `places` and `outcome` add the early retrieval counts. A
   * failed `outcome` answers `none` with `failed` and marks the request
   * degraded.
   */
  begin(
    text: string,
    tenantId: string,
    lang: string,
    signals: Promise<EarlyTownSignals>,
  ): TownRun {
    const words = queryWords(text);
    if (words.length === 0) {
      return {
        quick: Promise.resolve([]),
        places: Promise.resolve([]),
        outcome: Promise.resolve({ kind: 'none' }),
      };
    }
    const named = this.tenantPlaces(tenantId, lang).then(
      async ({ states, cityDocs }) => ({
        states,
        cityDocs,
        candidates: await this.candidatesFor(townSlices(words), states),
      }),
    );
    named.catch(() => undefined);
    const possible = named.then(({ candidates, cityDocs }) =>
      possiblePlaces(words, candidates, cityDocs),
    );
    const quick = possible.catch(() => []);
    const counted = named.then(async ({ candidates, cityDocs }) => {
      const { wordDocs } = await signals;
      const evidenceOf = (slice: string) =>
        nameEvidence(slice, cityDocs, wordDocs);
      return { candidates, evidenceOf, wordDocs };
    });
    const places = counted
      .then(async ({ candidates, evidenceOf }) =>
        confirmedPlaces(words, candidates, evidenceOf, await possible),
      )
      .catch(() => []);
    const outcome = (async (): Promise<TownResolution & { failed?: true }> => {
      try {
        const { candidates, evidenceOf, wordDocs } = await counted;
        const resolution = resolveTown(words, candidates, evidenceOf);
        if (resolution.kind === 'none') {
          return await this.offerMisspelled(words, await named, wordDocs);
        }
        if (resolution.kind !== 'apply') return resolution;
        const street = await this.hasStreetBefore(
          words,
          resolution.matched_text,
          lang,
        );
        return street ? { ...resolution, street } : resolution;
      } catch (error) {
        this.logger.warn(
          `Typed town lookup failed: ${(error as Error)?.name ?? 'error'}`,
        );
        noteDegraded();
        return { kind: 'none', failed: true };
      }
    })();
    return { quick, places, outcome };
  }

  /** The town the text names (`outcome` of `begin`). */
  resolve(
    text: string,
    tenantId: string,
    lang: string,
    signals: Promise<EarlyTownSignals>,
  ): Promise<TownResolution & { failed?: true }> {
    return this.begin(text, tenantId, lang, signals).outcome;
  }
}
