import type { ResultList } from '../../search/internal/relevance-cutoff/fused-cut';
import { MetricsService } from 'src/metrics/metrics.service';
import {
  HttpException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ParameterBadRequestException } from '../../common/errors/api-error';
import { ConfigService } from '@nestjs/config';
import { Span } from '@opentelemetry/api';
import { withSpan, withSpanSync } from 'src/common/tracing/with-span';
import { HeadersDto } from 'src/common/dto/headers.dto';
import { SearchResourcesQueryDto } from 'src/search/dto/search-query.dto';
import {
  EarlyTownSignals,
  FusionPlan,
  HybridSearchResult,
  HybridSearchService,
  isBoostableUrgency,
  NeedScore,
} from 'src/search/hybrid-search.service';
import { MAIN_PARTY, TabBatch } from 'src/search/tab-batch';
import * as rules from '../rules';
import { MATCH, Match, matchOf } from '../rules/match';
import {
  namedOrganization,
  nameWords,
} from 'src/search/internal/name-match/name-match';
import { hitText } from 'src/search/internal/text-matching/hit-text';
import { needDescription } from '../rules/need-text';
import { toContractClarification } from '../rules/contract';
import {
  floorOnlyEmergency,
  isFullV2Locale,
  localizeClarification,
} from '../rules/localize';
import { isTier1, isTier2, NX, withParents } from '../rules/sune';
import {
  AiClassificationSetting,
  EmergencyBand,
  FinalizeInput,
  EmergencySignal,
  RulesRequest,
  RulesSignals,
  Hotline,
} from '../rules/types';
import { TaxonomyService } from 'src/taxonomy/taxonomy.service';
import { SearchResourcesBodyDto } from 'src/search/dto/search-body.dto';
import {
  V2RelevanceCutoffValue,
  V2SearchQueryDto,
} from './dto/v2-search-query.dto';
import {
  V2NeedTabDto,
  V2LocationNoteDto,
  V2SearchHitDto,
  V2SearchResponseDto,
  V2SearchPinsResponseDto,
} from './dto/v2-search-response.dto';
import { toV2Region } from './typed-town/to-v2-region';
import { DEFAULT_ADDRESS_DISTANCE_MI } from './typed-town/address-place';
import type {
  AppliedTown,
  PlaceName,
  TownMatch,
  TypedPlace,
} from './typed-town/detect';
import { TenantConfigService } from 'src/cms-config/tenant-config.service';
import { SearchConfigCache } from 'src/cms-config/types/search-config-cache';
import { SearchClassificationClient } from './search-classification.client';
import type { RankTrace } from '../../search/internal/ranking/rank-trace';
import { contentWords } from 'src/search/internal/text-matching/word-rarity';
import { functionWordsFor } from 'src/search/internal/text-matching/function-words';
import { wordsOfEveryLanguage } from 'src/search/internal/text-matching/words';
import { modelText } from './model-text';
import { applyCorrections } from 'src/search/internal/text-matching/word-rarity';
import {
  crisisPinsFor,
  crisisPinsForEmptyList,
  type CrisisPins,
} from './crisis-pins';
import { marksOf } from './needs-marks';
import { CRISIS_POOL } from './crisis-pool';
import { envFlag } from 'src/common/config/configuration';
import {
  RegionReachService,
  RegionService,
  RegionSummaryDto,
} from 'src/region/internal';
import { SearchService } from 'src/search/search.service';
import { SearchPinsResponseDto } from '../../search/dto/search-pins-response.dto';
import { toV2PinsResponse } from './answer/pins';
import { resolveArea } from 'src/search/internal/area/resolve-area';
import {
  DEFAULT_RADIUS_MATCH,
  MAX_AREA_DISTANCE_MI,
} from 'src/search/internal/area/area-match';
import {
  noteDegraded,
  readBesideList,
  runTrackingDegraded,
  listAlreadyDecided,
  runReportingLoss,
} from 'src/common/degraded/degraded-scope';
import { answerCacheKey, type AnswerCacheRequest } from './answer-cache-key';
import {
  TownResolution,
  withoutTownText,
  placeLeadOf,
  queryWords as allWords,
} from './typed-town/detect';
import { TownRun, TypedTownService } from './typed-town/typed-town.service';
import { classifyOutcomeOf } from './classify-outcome';
import { EligibilitySignal } from './eligibility-signal';
import { SavedList, V2AnswerCache } from './v2-answer-cache';
import { RequestLists } from './request-lists';
import {
  ListGoneError,
  type DecidedList,
} from '../../search/internal/ranking/decided-list';
import {
  isMarkedNotStorable,
  markNotStorable,
} from 'src/common/interceptors/cdn-cache-control.interceptor';

// Signals when there is no typed text: nothing to classify. `emergency: null`
// means the check did not run (same as the rules engine's own specs).
const NO_TEXT_SIGNALS: RulesSignals = {
  needs: { status: 'ok', scores: {} },
  emergency: null,
};

const totalLogger = new Logger('V2SearchService');

/**
 * Hit total, or `null` ("not counted") when Elasticsearch sent a shape that
 * cannot be read. 0 would be wrong: finalize drops every needs question at 0.
 * Logs the shape type only, never the query (David, PR #279 review).
 */
const hitsTotal = (response: {
  search?: { hits?: { total?: unknown } };
}): number | null => {
  const total = response.search?.hits?.total;
  if (typeof total === 'number' && Number.isFinite(total)) return total;
  const value = (total as { value?: unknown } | null | undefined)?.value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  totalLogger.warn(
    `hits.total unreadable (${total === null ? 'null' : typeof total}); treated as not counted`,
  );
  return null;
};

/**
 * Hit total for the clarify counts: `null` ("not counted") when searchHybrid
 * flagged the total as unreadable (`totalCounted: false`), else `hitsTotal`.
 */
const countedTotal = (response: {
  totalCounted?: false;
  serviceTotal?: number;
  search?: { hits?: { total?: unknown } };
}): number | null =>
  response.totalCounted === false
    ? null
    : (response.serviceTotal ?? hitsTotal(response));

/** The need area of a code: its first two parts (N-LEG-02 is in N-LEG). */
const topNeedOf = (code: string): string =>
  code.split('-').slice(0, 2).join('-');

const ALL_RESULTS_TAB = 'all_results';
const ALL_NEEDS_TAB = 'all_needs';

type NeedTabDef = {
  key: string;
  areas: string[];
  coversAll: boolean;
  memberNeeds: string[][];
  picks: string[];
  scores: NeedScore[];
};

type NeedTabRead = Pick<NeedTabDef, 'key' | 'areas' | 'coversAll'> & {
  count: number | null;
  facets: V2SearchResponseDto['facets'];
  hits: V2SearchHitDto[];
};

type NeedTabRun = {
  tabs: NeedTabRead[];
  failed: boolean;
  decided: [tab: string, list: DecidedList][];
};

const needTabDefs = (
  selectedNeeds: string[],
  sentNeeds: string[],
  needScores: NeedScore[],
): NeedTabDef[] => {
  const areas = [...new Set(selectedNeeds.map(topNeedOf))];
  const picksIn = (area: string) =>
    selectedNeeds.filter((code) => topNeedOf(code) === area);
  const sentIn = (area: string) =>
    sentNeeds.filter((code) => topNeedOf(code) === area);
  return [
    ...(areas.length > 1
      ? [
          {
            key: ALL_NEEDS_TAB,
            areas,
            coversAll: true,
            memberNeeds: areas.map(sentIn),
            picks: selectedNeeds,
            scores: needScores,
          },
        ]
      : []),
    ...areas.map((area) => ({
      key: area,
      areas: [area],
      coversAll: areas.length === 1,
      memberNeeds: [sentIn(area)],
      picks: picksIn(area),
      scores: needScores.filter((n) => topNeedOf(n.code) === area),
    })),
  ];
};

/**
 * The pins' share of what the list does with picks: they rank and cut the kept
 * set, and an open need tab keeps only its members, with that tab's need list.
 */
const needFilterOf = (
  dto: V2SearchQueryDto,
  needScores: NeedScore[] | undefined,
) => {
  const sentNeeds = dto.needs ?? [];
  const picked = withParents(sentNeeds.filter((c) => c !== 'N-X'));
  if (picked.length === 0) return {};
  const tab = needTabDefs(picked, sentNeeds, needScores ?? []).find(
    (def) => def.key === dto.need_tab,
  );
  return {
    selectedNeeds: tab?.picks ?? picked,
    fusionPlanFor: () => fusionPlanOf('trusted', sentNeeds),
    ...(tab && {
      listNeeds: { needScores, selectedNeeds: picked },
      needScores: tab.scores,
      memberNeeds: tab.memberNeeds,
      memberStrong: true,
    }),
  };
};

/** A likely area the person has neither picked nor denied (Lucas 2026-12-14). */
const hasUnansweredArea = (
  needs: { code: string; state: string }[],
  answered: string[],
): boolean => {
  const answeredAreas = new Set(answered.map(topNeedOf));
  return needs.some(
    (n) =>
      n.state === 'use' &&
      n.code !== NX &&
      !answeredAreas.has(topNeedOf(n.code)),
  );
};

const needTabsReply = (
  main: V2SearchHitDto[],
  tabs: NeedTabRead[],
  all: Pick<NeedTabRead, 'count' | 'facets'> | undefined,
  waiting: boolean,
): { need_tabs: V2NeedTabDto[]; hits: V2SearchHitDto[] } => {
  const cards = new Map<string, V2SearchHitDto>(
    main.map((hit) => [hit._id, hit]),
  );
  for (const hit of tabs.flatMap((tab) => tab.hits)) {
    const held = cards.get(hit._id);
    cards.set(
      hit._id,
      held
        ? {
            ...held,
            ...(held.matched_needs && {
              matched_needs: [
                ...new Set([
                  ...held.matched_needs,
                  ...(hit.matched_needs ?? []),
                ]),
              ],
            }),
          }
        : hit,
    );
  }
  const opens = (tab: NeedTabRead) => (!waiting || !all) && tab.coversAll;
  return {
    hits: [...cards.values()],
    need_tabs: [
      ...(all
        ? [
            {
              key: ALL_RESULTS_TAB,
              areas: [],
              count: all.count,
              facets: all.facets,
              ids: main.map((hit) => hit._id),
              default: !tabs.some(opens),
            },
          ]
        : []),
      ...tabs.map((tab) => ({
        key: tab.key,
        areas: tab.areas,
        count: tab.count,
        facets: tab.facets,
        ids: tab.hits.map((hit) => hit._id),
        default: opens(tab),
      })),
    ],
  };
};

export const PAGE_NOT_READ_TEXT =
  'This page could not be read completely. Try again.';

/** An incomplete list: page 1 and an emergency answer say so, a later page fails. */
function incompleteAnswer(
  answer: V2SearchResponseDto,
  page: number,
  asksEmergency: boolean,
): V2SearchResponseDto {
  if (page > 1 && !asksEmergency) {
    throw new ServiceUnavailableException(PAGE_NOT_READ_TEXT);
  }
  return Object.assign({}, answer, { partial: true as const });
}

/** A later page that Elasticsearch did not answer fails like one read in part. */
function throwPageError(error: unknown, page: number): never {
  if (page === 1 || error instanceof HttpException) throw error;
  const { message, stack } = error as Error;
  totalLogger.error(`v2 page ${page} not read: ${message}`, stack);
  throw new ServiceUnavailableException(PAGE_NOT_READ_TEXT);
}

/** The page is cut short (timeout, failed shard), or its total failed. */
const isPartial = ({
  search,
  totalCounted,
}: Pick<HybridSearchResult, 'search' | 'totalCounted'>): boolean =>
  search.timed_out || search._shards.failed > 0 || totalCounted === false;

// ml-broker rejects classify text longer than 512 characters after stripping
// (422). See ml-broker/src/tasks/search_classification/schemas.py. A longer
// text would turn into error signals and hide the emergency band, so the text
// sent to classify is cut to this length. The search itself uses the full query.
export const CLASSIFY_MAX_TEXT_LENGTH = 512;

/**
 * At most `max` UTF-16 units, never ending on the first half of a surrogate
 * pair: half an emoji is not valid text for ml-broker, and a failed classify
 * hides the emergency band (David, PR #279 review).
 */
function cutWholeCharacters(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  const splitsPair = last >= 0xd800 && last <= 0xdbff;
  return text.slice(0, splitsPair ? max - 1 : max);
}

// Filler the function-word lists do not hold ("ok" is not a stop word in
// search, so it is kept out of the stop words).
const FILLER_WORDS = wordsOfEveryLanguage('filler');

/**
 * True when the text has a content word: a token with 2 or more letters
 * (Unicode letters; digits-only does not count) that is not a function word of
 * the request language. A language with no list counts any such token. The soft
 * emergency card needs one (Lucas 2026-11-17): "i", "ok", "123" and "?" get no card.
 */
export function hasContentWord(text: string, lang: string): boolean {
  return contentWords(text, lang).some(
    (w) => !FILLER_WORDS.has(w) && /\p{L}.*\p{L}/u.test(w),
  );
}

const TOO_COMPLEX_TYPE = 'too_complex_to_determinize_exception';

/** Elasticsearch said the index does not exist (`hybrid_search_resources_<lang>`). */
function isIndexNotFound(error: unknown): boolean {
  const body = (error as { meta?: { body?: { error?: { type?: unknown } } } })
    ?.meta?.body;
  return body?.error?.type === 'index_not_found_exception';
}

/**
 * Elasticsearch refused to build the query because the text is too large: a
 * prefix longer than index.max_regex_length (1000), or a prefix automaton with
 * more than 1000 states (non-ASCII text reaches it under 1000 characters).
 */
function isQueryTooLarge(error: unknown): boolean {
  const err = (
    error as {
      meta?: {
        body?: {
          error?: {
            root_cause?: { type?: unknown; reason?: unknown }[];
            caused_by?: { type?: unknown };
          };
        };
      };
    }
  )?.meta?.body?.error;
  const causes = err?.root_cause;
  if (err?.caused_by?.type === TOO_COMPLEX_TYPE) return true;
  if (!Array.isArray(causes)) return false;
  return causes.some(
    (c) =>
      c?.type === TOO_COMPLEX_TYPE ||
      // Message match kept on purpose: Elasticsearch gives the prefix-length
      // and automaton-size errors only the generic `query_shard_exception`
      // type, which also covers unrelated query errors. No narrower type exists.
      (typeof c?.reason === 'string' &&
        (c.reason.includes('automaton is too large') ||
          c.reason.includes('has exceeded the allowed maximum'))),
  );
}

/**
 * Tenant setting "AI classification off" (ADR 0039 Decisions 52, 60), read from
 * the `ai_classification` field of the `search_config:<tenant>` Redis value.
 * v2 has its own field: the v1 `search_engine` (classic or hybrid) must not
 * switch v2 AI off. Only exactly `off` is off; missing, null or unknown is on,
 * so a tenant is never switched off by a gap.
 */
export function tenantAiClassification(
  config: SearchConfigCache | null | undefined,
): AiClassificationSetting {
  return config?.ai_classification === 'off' ? 'off' : 'on';
}

/**
 * Tenant setting "relevance cutoff default" (`cutoff_window` in the
 * `search_config:<tenant>` Redis value). Only exactly `off` is off; missing,
 * null or unknown is on, so a gap never turns the cut off.
 */
export function tenantCutoffWindow(
  config: SearchConfigCache | null | undefined,
): boolean {
  return config?.cutoff_window !== 'off';
}

const LIST_OF_CUTOFF: Partial<
  Record<V2RelevanceCutoffValue, ResultList | undefined>
> = { on: 'best', loose: 'all' };

const resultListOf = (query: V2SearchQueryDto): ResultList | undefined =>
  LIST_OF_CUTOFF[query.relevance_cutoff ?? 'off'];

/** The search itself knows `on` and `off`; `loose` is `on` with the list All. */
const oneCutoffOf = (query: V2SearchQueryDto) =>
  query.relevance_cutoff === 'loose' ? { relevance_cutoff: 'on' as const } : {};

const MAX_HOTLINES = 4;

const isTextList = (query: V2SearchQueryDto): boolean =>
  !!resultListOf(query) && !!query.query.trim();

/** One request form for the saved answer and lists, so every route finds them. */
const cacheRequestOf = (
  args: Pick<AnswerCacheRequest, 'headers' | 'query' | 'body'>,
  cutoffWindow: boolean,
): AnswerCacheRequest => {
  const { town, ...withoutTown } = args.query;
  return {
    ...args,
    query: withoutTown as V2SearchQueryDto,
    cutoffWindow,
    crisisPool: CRISIS_POOL,
    town: town === 'off' ? 'off' : 'auto',
  };
};

const savedTabsOf = async (
  lists: RequestLists,
  defs: NeedTabDef[],
): Promise<Map<string, DecidedList>> => {
  const reads = await Promise.all(
    defs.map(async ({ key }) => ({ key, saved: await lists.read(key) })),
  );
  return new Map(
    reads.flatMap(({ key, saved }) =>
      saved ? [[key, saved.list] as const] : [],
    ),
  );
};

const newTabsOf = (
  defs: NeedTabDef[],
  saved: ReadonlyMap<string, DecidedList>,
): NeedTabDef[] => defs.filter(({ key }) => !saved.has(key));

/**
 * Tenant hotlines from `search_config:<tenant>` (ADR 0039: shown only in the
 * emergency question). Keeps entries with a non-empty label and number, trimmed,
 * at most 4, in order. Anything malformed gives [], and the rules engine then
 * uses its default hotlines (988 and 911).
 */
export function tenantHotlines(
  config: SearchConfigCache | null | undefined,
): Hotline[] {
  const raw: unknown = config?.hotlines;
  if (!Array.isArray(raw)) return [];
  const out: Hotline[] = [];
  for (const item of raw) {
    const { label, number } = (item ?? {}) as Record<string, unknown>;
    if (typeof label !== 'string' || typeof number !== 'string') continue;
    const l = label.trim();
    const n = number.trim();
    if (l && n) out.push({ label: l, number: n });
    if (out.length === MAX_HOTLINES) break;
  }
  return out;
}

const NO_TOWN_SIGNALS: EarlyTownSignals = { wordDocs: null };

type HybridCall = Parameters<HybridSearchService['searchHybrid']>[0];

const WEAK_TEXT_WEIGHT = 0.25;
const UNSURE_MEANING_WEIGHT = 0.25;

const PICKED_NEED_WEIGHT = 2;
const PICKED_NAME_LIFT_WEIGHT = 1;

type TextMatch = 'weak' | 'wordsOnly' | 'trusted';

function fusionPlanOf(match: TextMatch, callerNeeds: string[]): FusionPlan {
  if (match === 'weak' && callerNeeds.length > 0) {
    return { textWeight: WEAK_TEXT_WEIGHT, cut: 'never' };
  }
  if (callerNeeds.some((code) => code !== 'N-X')) {
    return {
      textWeight: 1,
      needWeight: PICKED_NEED_WEIGHT,
      nameLiftWeight: PICKED_NAME_LIFT_WEIGHT,
      tieAwareNeeds: true,
      cut: 'always',
    };
  }
  return {
    textWeight: 1,
    ...(match === 'wordsOnly' && { meaningWeight: UNSURE_MEANING_WEIGHT }),
    cut: 'always',
  };
}

/** The texts of a result page's top hits. */
export function topTexts(response: {
  search?: { hits?: { hits?: unknown[] } };
}): string[] {
  return (response.search?.hits?.hits ?? [])
    .slice(0, MATCH.topN)
    .map((h) => hitText((h as { _source?: unknown })._source));
}

/** A weak match shows no results, no facets and no relevance cut (Lucas 2026-11-18). */
function emptyResults<T extends HybridSearchResult>(
  response: Omit<T, 'needCounts' | 'judges'>,
): Omit<T, 'needCounts' | 'judges' | 'relevance_cutoff' | 'nearby' | 'list'> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { relevance_cutoff, nearby, list, ...rest } = response as Record<
    string,
    unknown
  >;
  return {
    ...rest,
    search: {
      ...(response as HybridSearchResult).search,
      hits: {
        total: { value: 0, relation: 'eq' },
        max_score: null,
        hits: [],
      },
    },
    facets: [],
  } as never;
}

/**
 * An Elasticsearch failure that the caller caused becomes a 400: an unknown
 * language has no index, and a too-large query text cannot be built. Any other
 * error is rethrown unchanged.
 */
function throwCallerError(error: unknown, headers: HeadersDto): never {
  if (isIndexNotFound(error)) {
    const message = `no search index for accept-language ${headers['accept-language']}`;
    throw ParameterBadRequestException.naming(
      'locale',
      'unsupported_value',
      message,
    );
  }
  if (isQueryTooLarge(error)) {
    const message = 'query is too long for search';
    throw new ParameterBadRequestException(message, [
      { parameter: 'query', code: 'too_long', message },
    ]);
  }
  throw error;
}

/**
 * A used urgency U-1..U-4 lifts services tagged with that level (ISS-2867).
 * U-0 comes only from the emergency check and has no service weights. Shared
 * by the list and the pins, so both rank the same kept set.
 */
function urgencyBoostOf(
  decision: { urgency: { source?: string; state: string; value: string } },
  signals: { urgency?: { score?: number } | null },
): HybridCall['urgencyBoost'] {
  const u = decision.urgency;
  const urgencyScore =
    u.source === 'caller' ? 1 : (signals.urgency?.score ?? 0);
  return u.state === 'use' && isBoostableUrgency(u.value, urgencyScore)
    ? { code: u.value, score: urgencyScore }
    : undefined;
}

const ELIGIBILITY_FAILED_CAUSES: ReadonlySet<string> = new Set([
  'error',
  'malformed',
  'failed',
  'missing',
]);

const eligibilityOf = (
  signal: EligibilitySignal,
): Pick<HybridCall, 'eligibility'> => {
  if (signal.status === 'ok') return { eligibility: { values: signal.codes } };
  return ELIGIBILITY_FAILED_CAUSES.has(signal.cause)
    ? { eligibility: { values: [], unavailable: true } }
    : {};
};

type TownOutcome = TownResolution & {
  failed?: true;
  replacedTown?: PlaceName;
};

const placeNameOf = ({ matched_text, region }: AppliedTown): PlaceName => ({
  matched_text,
  state: region.state,
  sure: true,
});

const addressOf = (resolution: TownOutcome, text: string): PlaceName[] => {
  const { address } = resolution;
  if (!address) return [];
  return [
    {
      matched_text: allWords(text).slice(address.from, address.to).join(' '),
      ...(resolution.kind === 'apply' && { state: resolution.region.state }),
      sure: true,
    },
  ];
};

const addressWordsOnly = ({ address }: TownOutcome): TownOutcome => ({
  kind: 'none',
  ...(address && { address }),
});

const replacedByPickedPlace = (outcome: TownOutcome): TownOutcome => ({
  ...addressWordsOnly(outcome),
  ...(outcome.kind === 'apply' && { replacedTown: placeNameOf(outcome) }),
});

const placeWordsOf = (
  resolution: TownOutcome | undefined,
  text: string,
): PlaceName[] => {
  if (!resolution) return [];
  return [
    ...(resolution.kind === 'apply' ? [placeNameOf(resolution)] : []),
    ...(resolution.replacedTown ? [resolution.replacedTown] : []),
    ...addressOf(resolution, text),
  ];
};

const isAddress = ({ region }: { region: TypedPlace }): boolean =>
  region.type === 'address';

const holdsAddress = (resolution: TownOutcome | undefined): boolean => {
  if (!resolution || resolution.kind === 'none') return false;
  return resolution.kind === 'apply'
    ? isAddress(resolution) || (resolution.offers ?? []).some(isAddress)
    : resolution.options.some(isAddress);
};

/** A saved list keeps the town it was decided in: it is not looked up again. */
function townRunOfSavedList(town: AppliedTown): TownRun {
  const places = Promise.resolve([placeNameOf(town)]);
  return { quick: places, places, outcome: Promise.resolve(town) };
}

/** A spelling correction never lowers the danger the typed text showed. */
function moreUrgent(
  typed: EmergencySignal | null,
  corrected: EmergencySignal | null,
): EmergencySignal | null {
  if (typed?.status !== 'ok') return corrected;
  const rank = (s: EmergencySignal | null) =>
    s?.status === 'ok' ? (s.floor_hit ? 1 : 0) * 2 + (s.score ?? 0) : -1;
  return rank(typed) > rank(corrected) ? typed : corrected;
}

/** The text without the places and their lead words, the last place first. */
function withoutPlaces(
  text: string,
  places: readonly PlaceName[],
  lang: string,
): string {
  return places.reduceRight(
    (rest, { matched_text, state }) =>
      withoutTownText(rest, matched_text, state, placeLeadOf(lang)),
    text,
  );
}

/** The words of the text beside the places and their lead words. */
function wordsBesidePlace(
  text: string,
  places: readonly PlaceName[],
  lang: string,
): string[] {
  return allWords(withoutPlaces(text, places, lang));
}

function isPlaceAlone(
  text: string,
  places: readonly PlaceName[],
  lang: string,
): boolean {
  return (
    places.length > 0 &&
    places.every(({ sure }) => sure) &&
    !/\p{S}/u.test(text) &&
    wordsBesidePlace(text, places, lang).length === 0
  );
}

/** A place alone has no word or symbol (such as an SOS emoji) that can show danger, so the model's guess from its digits or name does not count; a crisis keyword still does. */
function withoutPlaceGuess(
  emergency: EmergencySignal | null,
): EmergencySignal | null {
  return emergency?.status === 'ok' && emergency.floor_hit === false
    ? { ...emergency, score: 0 }
    : emergency;
}

function offerInstead(resolution: TownOutcome): TownOutcome {
  if (resolution.kind !== 'apply') return resolution;
  const { region, matched_text, offers = [] } = resolution;
  return {
    kind: 'offer',
    reason: 'weak_match',
    options: [...offers, { region, matched_text }],
  };
}

function safeForEmergency(
  resolution: TownOutcome,
  band: EmergencyBand | undefined,
  rulesRequest: Pick<RulesRequest, 'urgency'>,
): TownOutcome {
  const emergency =
    band === 'popup' || band === 'unknown' || rulesRequest.urgency === 'U-0';
  return emergency ? offerInstead(resolution) : resolution;
}

/** The query the search runs: a typed town replaces `region`, a typed address is the point. */
function withTown(
  dto: V2SearchQueryDto,
  resolution: TownOutcome | undefined,
): V2SearchQueryDto {
  if (resolution?.kind !== 'apply') return dto;
  const { centroid } = resolution.region;
  if (isAddress(resolution) && centroid) {
    return {
      ...dto,
      region: undefined,
      coords: [centroid.lng, centroid.lat],
      distance: dto.address_distance ?? DEFAULT_ADDRESS_DISTANCE_MI,
    };
  }
  return {
    ...dto,
    coords: undefined,
    region: [resolution.region.id],
    ...(dto.distance > MAX_AREA_DISTANCE_MI && { distance: 0 }),
  };
}

/**
 * The typed place applied, the text holds nothing else and it reads as no
 * emergency: the area is listed like an empty query. Every word counts here,
 * a single digit or letter too.
 */
function isPlaceOnly(
  text: string,
  resolution: TownOutcome | undefined,
  band: EmergencyBand | undefined,
  lang: string,
): boolean {
  const places = placeWordsOf(resolution, text);
  if (places.length === 0) return false;
  if (band !== 'none') return false;
  const functionWords = functionWordsFor(lang);
  return wordsBesidePlace(text, places, lang).every(
    (word) => FILLER_WORDS.has(word) || functionWords?.has(word),
  );
}
function rankingText(
  text: string,
  resolution: TownOutcome | undefined,
  lang: string,
): string {
  const places = placeWordsOf(resolution, text);
  if (places.length === 0) return text;
  const rest = withoutPlaces(text, places, lang);
  return hasContentWord(rest, lang) ? rest : text;
}

/** The only text the needs, emergency and urgency model reads: each place and one place-lead word (in, near, for, at; es en, para) right before it are out, so a place does not change the danger answer. A text with no other word stays whole. */
function modelInputText(
  text: string,
  places: readonly PlaceName[],
  lang: string,
): string {
  const rest = withoutPlaces(text, places, lang);
  return allWords(rest).length > 0 ? rest : text;
}

const locationNote = (
  reason: V2LocationNoteDto['reason'],
  options: readonly TownMatch[],
): V2LocationNoteDto => ({
  type: 'offer',
  reason,
  options: options.map((option) => ({
    ...option,
    region: toV2Region(option.region),
  })),
});

function locationFields(
  dto: V2SearchQueryDto,
  resolution: TownOutcome | undefined,
): Pick<V2SearchResponseDto, 'location_used' | 'location_note'> {
  if (!resolution) return {};
  if (resolution.kind === 'apply') {
    const { region, matched_text, offers } = resolution;
    return {
      location_used: {
        source: 'query',
        region: toV2Region(region),
        matched_text,
      },
      ...(offers && { location_note: locationNote('weak_match', offers) }),
    };
  }
  const location_used: V2SearchResponseDto['location_used'] = {
    source: dto.region?.length || dto.coords ? 'request' : 'none',
    ...(resolution.failed && { town_lookup_failed: true as const }),
  };
  return {
    location_used,
    ...(resolution.kind === 'offer' && {
      location_note: locationNote(resolution.reason, resolution.options),
    }),
  };
}

export interface SelectedRegions {
  regions: ReadonlyMap<string, RegionSummaryDto>;
  lookupFailed: boolean;
}

@Injectable()
export class V2SearchService {
  private readonly logger = new Logger(V2SearchService.name);

  constructor(
    private readonly classifier: SearchClassificationClient,
    private readonly hybridSearch: HybridSearchService,
    private readonly tenantConfig: TenantConfigService,
    private readonly regionService: RegionService,
    private readonly regionReach: RegionReachService,
    private readonly searchService: SearchService,
    private readonly configService: ConfigService,
    private readonly answerCache: V2AnswerCache,
    private readonly metrics: MetricsService,
    private readonly typedTown: TypedTownService,
    private readonly taxonomy: TaxonomyService,
  ) {}

  /** The town the query names (`none` for `town=off` or no text; the words of a street stay known, so they never rank). */
  private townOf(
    dto: V2SearchQueryDto,
    headers: HeadersDto,
    signals: Promise<EarlyTownSignals>,
  ): TownRun {
    const none = Promise.resolve<TownOutcome>({ kind: 'none' });
    if (dto.query.trim().length === 0) {
      const places = Promise.resolve([]);
      return { quick: places, places, outcome: none };
    }
    const run = this.typedTown.begin(
      dto.query,
      headers['x-tenant-id'],
      headers['accept-language'] || 'en',
      signals,
      { region: dto.region, coords: dto.coords },
    );
    if (dto.town !== 'off') return run;
    const picked = Boolean(dto.region?.length || dto.coords);
    return {
      ...run,
      outcome: run.outcome.then(
        picked ? replacedByPickedPlace : addressWordsOnly,
      ),
    };
  }

  /** The town a saved list was decided in, else a new lookup. */
  private townRunOf(
    savedList: SavedList | undefined,
    dto: V2SearchQueryDto,
    headers: HeadersDto,
    signals: () => Promise<EarlyTownSignals>,
  ): TownRun {
    return savedList?.town
      ? townRunOfSavedList(savedList.town)
      : this.townOf(dto, headers, signals());
  }

  /** The word counts that tell a typed town from a common word, for a request with no early retrieval. */
  private townSignals(
    dto: V2SearchQueryDto,
    headers: HeadersDto,
  ): Promise<EarlyTownSignals> {
    if (dto.query.trim().length === 0) {
      return Promise.resolve(NO_TOWN_SIGNALS);
    }
    return this.hybridSearch.townWordSignals({
      headers,
      query: { query: modelText(dto.query) },
    });
  }

  /** A search with no place: a crisis pin must serve the tenant's state (Lucas 12-11). A failed or empty state read keeps today's pins and marks the response degraded. */
  private async withTenantState(
    crisisPins: CrisisPins,
    headers: HeadersDto,
  ): Promise<CrisisPins> {
    try {
      const { states } = await this.typedTown.tenantPlaces(
        headers['x-tenant-id'],
        headers['accept-language'] || 'en',
      );
      if (states.length === 0) return crisisPins;
      return {
        ...crisisPins,
        stateArea: {
          regionIds: states.map((state) => `state:${state}`),
          distance: 0,
          radiusMatch: DEFAULT_RADIUS_MATCH,
          unlocated: 'virtual',
        },
      };
    } catch (error) {
      noteDegraded();
      totalLogger.warn(`crisis state read failed: ${(error as Error).message}`);
      return crisisPins;
    }
  }

  /** Weak match (ISS-2796): the text found nothing the judges trust. */
  private textMatchOf(
    decided: Pick<
      Awaited<ReturnType<typeof this.classifyAndDecide>>,
      'rulesRequest' | 'signals' | 'aiClassification'
    >,
    searched: string,
    callerNeeds: string[],
    lang: string,
  ) {
    return (
      judges: HybridSearchResult['judges'],
      crisisPinned: boolean,
    ): TextMatch => {
      if (crisisPinned && callerNeeds.length === 0) return 'trusted';
      const input = {
        req: decided.rulesRequest,
        signals: decided.signals,
        ai: decided.aiClassification,
        judges: judges ?? null,
        has_content_word_raw: contentWords(searched, lang).length > 0,
      };
      if (rules.isWeakMatch(input)) return 'weak';
      return rules.wordsBeatMeaning(input) ? 'wordsOnly' : 'trusted';
    };
  }

  /**
   * What the list also reads to rank and cut: eligibility, crisis pins and the
   * weak match. With the lists Best and All the pins read the same, so they
   * hold exactly the services of the list.
   */
  private async listRankingOf(args: {
    decided: Awaited<ReturnType<typeof this.classifyAndDecide>>;
    searched: string;
    dto: V2SearchQueryDto;
    headers: HeadersDto;
    lang: string;
  }): Promise<
    Pick<
      HybridCall,
      | 'eligibility'
      | 'crisisPins'
      | 'crisisPinsWhenEmpty'
      | 'fusionPlanFor'
      | 'showsNothing'
    >
  > {
    const { decided, searched, dto, headers, lang } = args;
    const callerNeeds = dto.needs ?? [];
    const textMatch = this.textMatchOf(decided, searched, callerNeeds, lang);
    const pins = crisisPinsFor(
      decided.decision,
      decided.rulesRequest,
      CRISIS_POOL,
    );
    const pinsWhenEmpty = crisisPinsForEmptyList(decided.decision, CRISIS_POOL);
    const hasPlace = (dto.region?.length ?? 0) > 0 || dto.coords !== undefined;
    const inState = (crisisPins: CrisisPins) =>
      hasPlace ? crisisPins : this.withTenantState(crisisPins, headers);
    return {
      ...eligibilityOf(decided.eligibility),
      ...(pins && { crisisPins: await inState(pins) }),
      ...(pinsWhenEmpty && {
        crisisPinsWhenEmpty: await inState(pinsWhenEmpty),
      }),
      fusionPlanFor: (judges, crisisPinned) =>
        fusionPlanOf(textMatch(judges, crisisPinned), callerNeeds),
      showsNothing: (judges, crisisPinned) =>
        callerNeeds.length === 0 && textMatch(judges, crisisPinned) === 'weak',
    };
  }

  /** Question rule v1: the words the keyword list may name an org by. The list and the pins use the same. */
  private orgWordsOf(text: string, headers: HeadersDto): string[] {
    return nameWords(contentWords(text, headers['accept-language'] || 'en'));
  }

  /** The words a name is read from: of the ranked text, and of the whole text when the ranked text lacks the typed place. */
  private nameReadingsOf(
    ranked: string,
    whole: string,
    headers: HeadersDto,
  ): Pick<HybridCall, 'nameWords' | 'nameWordsWithPlace'> {
    const words = this.orgWordsOf(ranked, headers);
    if (words.length === 0) return {};
    return {
      nameWords: words,
      ...(ranked !== whole && {
        nameWordsWithPlace: this.orgWordsOf(whole, headers),
      }),
    };
  }

  /**
   * One hybrid search. The language picks the index; an unknown language has
   * no index. That was a 500 (break run 2026-11-14) and is a caller error.
   */
  private runSearch(
    call: HybridCall,
    headers: HeadersDto,
  ): Promise<HybridSearchResult> {
    return this.hybridSearch
      .searchHybrid(call)
      .catch((error: unknown) => throwCallerError(error, headers));
  }

  /** The crisis services alone, as one list. A failed read leaves the list empty: the danger question still answers. */
  private async runCrisisOnly(
    call: HybridCall,
    headers: HeadersDto,
  ): Promise<HybridSearchResult | undefined> {
    try {
      return await withSpan('v2.retrieval.crisis_only', () =>
        this.runSearch(
          {
            ...call,
            query: { ...call.query, relevance_cutoff: 'on' },
            list: 'best',
            countCodes: undefined,
            countUrgent: undefined,
          },
          headers,
        ),
      );
    } catch (error) {
      noteDegraded();
      totalLogger.warn(
        `crisis services for an empty list failed: ${(error as Error).message}`,
      );
      return undefined;
    }
  }

  /**
   * Need tabs (`tabs=need`): each tab is the same search again with only that
   * tab's need list, its members filtered by the area's picked codes. A tab
   * that fails is dropped and the answer is not stored (never read as empty).
   */
  private async runNeedTabs(args: {
    hybridCall: HybridCall;
    headers: HeadersDto;
    defs: NeedTabDef[];
    batch: TabBatch | undefined;
    saved: ReadonlyMap<string, DecidedList>;
  }): Promise<NeedTabRun> {
    const { hybridCall, headers, defs, batch, saved } = args;
    const newTabs = newTabsOf(defs, saved);
    const { crisisPins: _crisisPins, ...shared } = hybridCall;
    void _crisisPins;
    const runs = await Promise.allSettled(
      defs.map((def) =>
        this.runSearch(
          {
            ...shared,
            needScores: def.scores,
            selectedNeeds: def.picks,
            memberNeeds: def.memberNeeds,
            memberStrong: true,
            countCodes: undefined,
            countUrgent: undefined,
            withPins: false,
            ...(saved.has(def.key)
              ? { decided: saved.get(def.key) }
              : batch && {
                  batch: { batch, party: newTabs.indexOf(def) + 1 },
                }),
          },
          headers,
        ),
      ),
    );
    const tabs: NeedTabRead[] = [];
    let failed = false;
    const decided: [string, DecidedList][] = [];
    runs.forEach((run, i) => {
      if (run.status === 'rejected' && run.reason instanceof ListGoneError) {
        throw run.reason;
      }
      if (
        run.status === 'rejected' ||
        isPartial(run.value) ||
        run.value.needListFailed
      ) {
        failed = true;
        return;
      }
      if (run.value.decided) decided.push([defs[i].key, run.value.decided]);
      const hits = run.value.search.hits.hits as V2SearchHitDto[];
      const count = countedTotal(run.value);
      if (hits.length === 0 && !(count !== null && count > 0)) return;
      tabs.push({
        key: defs[i].key,
        areas: defs[i].areas,
        coversAll: defs[i].coversAll,
        count,
        facets: run.value.facets as NeedTabRead['facets'],
        hits,
      });
    });
    return { tabs, failed, decided };
  }

  /**
   * New tabs of a saved main list. A tab keeps the cut of the whole list, so
   * the whole list is decided beside them, and only for them.
   */
  private async runTabsOfSavedMain(
    args: Omit<Parameters<typeof this.runNeedTabs>[0], 'batch'>,
  ): Promise<NeedTabRun> {
    const { headers, defs, saved } = args;
    const batch = this.hybridSearch.createTabBatch(
      newTabsOf(defs, saved).length + 1,
    );
    const hybridCall: HybridCall = {
      ...args.hybridCall,
      early: this.hybridSearch.startEarlyRetrieval(args.hybridCall),
      countCodes: undefined,
      countUrgent: undefined,
      withPins: false,
    };
    const [mainDecided, run] = await Promise.all([
      runReportingLoss(() =>
        this.runSearch(
          { ...hybridCall, batch: { batch, party: MAIN_PARTY } },
          headers,
        ),
      ).then(
        ({ listComplete }) => listComplete,
        () => false,
      ),
      this.runNeedTabs({ ...args, hybridCall, batch }),
    ]);
    return mainDecided ? run : { tabs: [], failed: true, decided: [] };
  }

  /**
   * Map pins for a v2 search: the same membership as `search` (child taxonomy
   * codes, region, and for a text query the same kept set), one lat and lng
   * pair, as the pins in the answer. A text query classifies, so the need list matches `search`; an
   * empty query makes no classify call. The region is resolved by
   * `SearchService.searchPins`, the same `resolveArea` as `search`.
   */
  async pins(args: {
    headers: HeadersDto;
    query: V2SearchQueryDto;
  }): Promise<V2SearchPinsResponseDto> {
    const { result, degraded } = await runTrackingDegraded(() =>
      this.runPins(args),
    );
    const pins = toV2PinsResponse(result);
    return degraded ? markNotStorable(pins) : pins;
  }

  private async runPins({
    headers,
    query: dto,
  }: {
    headers: HeadersDto;
    query: V2SearchQueryDto;
  }): Promise<SearchPinsResponseDto> {
    // Read for an empty query too: the ranking below uses the same settings.
    const searchConfig = await this.tenantConfig.getSearchConfig(
      headers['x-tenant-id'],
    );
    const savedList = await this.savedListOf({ headers, dto, searchConfig });
    const townRun = this.townRunOf(savedList, dto, headers, () =>
      this.townSignals(dto, headers),
    );
    const townPending = townRun.outcome;
    const text = dto.query;
    let needScores: NeedScore[] | undefined;
    let urgencyBoost: HybridCall['urgencyBoost'];
    let decided: Awaited<ReturnType<typeof this.classifyAndDecide>> | undefined;
    let searched = text;
    if (text.trim().length > 0) {
      ({ decided, searched } = await this.classifyCorrected(
        { headers, dto, text, searchConfig, typedTown: townRun },
        this.spellingFor(dto, headers),
      ));
      needScores = decided.needScores;
      // The same urgency as the list, so the pins come from the same kept set.
      urgencyBoost = urgencyBoostOf(decided.decision, decided.signals);
    }
    const townOutcome = await townPending;
    const lang = headers['accept-language'] || 'en';
    const band = decided?.decision.emergency_band;
    const resolution = decided
      ? safeForEmergency(townOutcome, band, decided.rulesRequest)
      : townOutcome;
    const placeOnly = !savedList && isPlaceOnly(text, resolution, band, lang);
    if (placeOnly) {
      needScores = undefined;
      urgencyBoost = undefined;
    }
    const ranked = placeOnly ? '' : rankingText(searched, resolution, lang);
    const needFilter = needFilterOf(dto, needScores);
    const placed = withTown(
      this.withCutoffDefault(dto, searchConfig),
      resolution,
    );
    const list = ranked.trim() ? resultListOf(placed) : undefined;
    const listRanking =
      list && decided
        ? await this.listRankingOf({
            decided,
            searched,
            dto: placed,
            headers,
            lang,
          })
        : undefined;
    /* eslint-disable @typescript-eslint/no-unused-vars */
    const {
      needs,
      not_needed,
      unanswered,
      crisis,
      urgency,
      clarify,
      town,
      address_distance,
      group_by,
      followers_per_service,
      autocorrect,
      include_pins,
      tabs,
      need_tab,
      ...v1Fields
    } = placed;
    /* eslint-enable @typescript-eslint/no-unused-vars */
    return this.searchService
      .searchPins({
        headers,
        query: {
          ...v1Fields,
          // The same text form as the list, so the pins keep the same set.
          ...(text.trim().length > 0 && { query: modelText(ranked) }),
          query_type: 'hybrid',
          ...oneCutoffOf(placed),
          ...(!ranked.trim() && { query: '', relevance_cutoff: 'off' }),
        } as SearchResourcesQueryDto,
        rankingVersion: 'v2',
        groupBy: dto.group_by,
        ...(needScores && { needScores }),
        ...needFilter,
        ...(urgencyBoost && { urgencyBoost }),
        ...this.nameReadingsOf(ranked, searched, headers),
        ...(list && { list }),
        ...listRanking,
      })
      .then((pins) =>
        isMarkedNotStorable(searchConfig) ? markNotStorable(pins) : pins,
      )
      .catch((error: unknown) => throwCallerError(error, headers));
  }

  /** The list that `search` saved for the same request. */
  private async savedListOf({
    headers,
    dto,
    searchConfig,
  }: {
    headers: HeadersDto;
    dto: V2SearchQueryDto;
    searchConfig: SearchConfigCache;
  }): Promise<SavedList | undefined> {
    const query = this.withCutoffDefault(dto, searchConfig);
    if (!isTextList(query)) return undefined;
    const request = cacheRequestOf(
      { headers, query },
      tenantCutoffWindow(searchConfig),
    );
    return new RequestLists(this.answerCache, request).read(ALL_RESULTS_TAB);
  }

  private spellingFor(
    dto: V2SearchQueryDto,
    headers: HeadersDto,
    early?: Parameters<HybridSearchService['spellingOf']>[2],
  ): Promise<Record<string, string>> {
    if (dto.autocorrect === 'off' || dto.query.trim().length === 0) {
      return Promise.resolve({});
    }
    return this.hybridSearch.spellingOf(headers, modelText(dto.query), early);
  }

  /**
   * Classifies the typed text without its possible places. When the confirmed
   * places read the text another way ("home", "hurt" are no place), classifies
   * it that way. After `town=off` with no picked Region the person may mean the
   * words, so they can show danger. When the index spells a word another way,
   * classifies the corrected text too and searches that.
   */
  private async classifyCorrected(
    args: {
      headers: HeadersDto;
      dto: V2SearchQueryDto;
      text: string;
      searchConfig: SearchConfigCache;
      typedTown: TownRun;
    },
    spelling: Promise<Record<string, string>>,
  ) {
    const { typedTown, ...request } = args;
    const quick = await typedTown.quick;
    const lang = args.headers['accept-language'] || 'en';
    const { dto } = args;
    const placeRefused = dto.town === 'off' && !dto.region?.length;
    const readOf = (text: string, places: readonly PlaceName[]) => ({
      modelInput: modelInputText(text, places, lang),
      placeAlone: !placeRefused && isPlaceAlone(text, places, lang),
    });
    const decide = (
      text: string,
      places: readonly PlaceName[],
      typedEmergency?: EmergencySignal | null,
    ) =>
      this.classifyAndDecide({
        ...request,
        text,
        ...readOf(text, places),
        typedEmergency,
      });
    const [first, corrections, places] = await Promise.all([
      decide(args.text, quick),
      spelling,
      typedTown.places,
    ]);
    const guessed = readOf(args.text, quick);
    const confirmed = readOf(args.text, places);
    const typed =
      guessed.modelInput === confirmed.modelInput &&
      guessed.placeAlone === confirmed.placeAlone
        ? first
        : await decide(args.text, places);
    const searched = applyCorrections(args.text, corrections);
    if (searched === args.text) return { decided: typed, searched };
    const corrected = await decide(searched, places, typed.signals.emergency);
    const usable = classifyOutcomeOf(corrected.signals) === 'ok';
    return { decided: usable ? corrected : typed, searched };
  }

  /**
   * Classify the text, then run the rules to decide the need boosts. Shared by
   * `run` and `pins`, so the pins need list equals the search page need list.
   * Classify never throws; a failure comes back as error signals.
   */
  private async classifyAndDecide({
    headers,
    dto,
    text,
    modelInput = text,
    placeAlone = false,
    searchConfig,
    typedEmergency = null,
  }: {
    headers: HeadersDto;
    dto: V2SearchQueryDto;
    text: string;
    modelInput?: string;
    placeAlone?: boolean;
    searchConfig: SearchConfigCache;
    typedEmergency?: EmergencySignal | null;
  }) {
    const hasText = text.trim().length > 0;
    const marks = marksOf(dto);
    const callerNeeds = marks.needs;
    // Classify is always on for the request (Lucas 2026-11-18): only the tenant
    // setting can turn the need guess off. Full v2 features only for en and es
    // (Lucas 2026-11-20): any other locale runs with AI classification off (no
    // need or urgency guesses, no need questions) and shows the danger question
    // only on a keyword-floor hit. The list and the map pins both come through
    // here, so they follow the same rule.
    const lang = headers['accept-language'] || 'en';
    const limitedLocale = !isFullV2Locale(lang);
    const aiClassification: AiClassificationSetting = limitedLocale
      ? 'off'
      : tenantAiClassification(searchConfig);
    const classified = hasText
      ? await withSpan('v2.classify', async (classifySpan) => {
          const result = await this.classifier.classify(
            cutWholeCharacters(modelText(modelInput), CLASSIFY_MAX_TEXT_LENGTH),
            headers['x-tenant-id'],
            aiClassification,
          );
          // Classify never throws; error signals mark a failed call.
          classifySpan.setAttribute(
            'v2.classify.failed',
            result.signals.emergency?.status === 'error',
          );
          return result;
        })
      : null;
    const eligibility: EligibilitySignal = !classified
      ? { status: 'unknown', cause: 'no_text' }
      : aiClassification === 'off'
        ? { status: 'unknown', cause: 'ai_off' }
        : classified.eligibility;
    const read = classified?.signals ?? NO_TEXT_SIGNALS;
    const classifiedSignals = placeAlone
      ? { ...read, emergency: withoutPlaceGuess(read.emergency) }
      : read;
    if (classifyOutcomeOf(classifiedSignals) !== 'ok') noteDegraded();
    const checked = {
      ...classifiedSignals,
      emergency: hasText
        ? classifiedSignals.emergency
        : await this.topicEmergency(dto.taxonomy, headers, aiClassification),
    };
    const signals = limitedLocale
      ? floorOnlyEmergency(checked)
      : {
          ...checked,
          emergency: moreUrgent(typedEmergency, checked.emergency),
        };
    const scores = classified?.scores ?? {};

    const rulesRequest: RulesRequest = {
      has_text: hasText,
      has_content_word: hasContentWord(modelInput, lang),
      needs: callerNeeds,
      passed_needs: marks.notNeeded,
      taxonomy_picked: (dto.taxonomy?.length ?? 0) > 0,
      skipped_needs: marks.unanswered,
      urgency: marks.urgency,
      crisis_declined: marks.crisis === 'no',
      crisis_skipped: marks.crisis === 'unanswered',
      clarify: dto.clarify === 'never' ? 'never' : 'auto',
      query: hasText ? modelText(text) : undefined,
      content_words: contentWords(text, lang),
    };
    // One context for every rules call of the request (decide, weak match).
    const tenantContext: rules.TenantContext = {
      ai_classification: aiClassification,
      hotlines: tenantHotlines(searchConfig),
      locale: lang,
    };
    const decision = withSpanSync('v2.rules.decide', () =>
      rules.decide(rulesRequest, signals, tenantContext),
    );

    const needScores: NeedScore[] = [];
    const picks = withParents(callerNeeds);
    const boostCodes = [
      ...decision.boost_needs,
      ...picks.filter((c) => !decision.boost_needs.includes(c)),
    ];
    for (const code of boostCodes) {
      const tier = isTier1(code) ? 'tier1' : isTier2(code) ? 'tier2' : null;
      if (!tier) continue;
      const picked = picks.includes(code);
      const score = picked ? 1 : scores[code];
      if (typeof score !== 'number') continue;
      needScores.push({ code, tier, score, ...(picked && { picked }) });
    }
    return {
      signals,
      rulesRequest,
      decision,
      needScores,
      modelVersion: classified?.modelVersion ?? null,
      aiClassification,
      tenantContext,
      eligibility,
    };
  }

  private async topicEmergency(
    codes: string[] | undefined,
    headers: HeadersDto,
    aiClassification: AiClassificationSetting,
  ): Promise<EmergencySignal | null> {
    if (!codes?.length) return null;
    return readBesideList('questions', async () => {
      try {
        const names = await this.taxonomy.namesOfCodes(headers, codes);
        if (names.length === 0) return null;
        const {
          signals: { emergency },
        } = await this.classifier.classify(
          cutWholeCharacters(names.join(', '), CLASSIFY_MAX_TEXT_LENGTH),
          headers['x-tenant-id'],
          aiClassification,
        );
        if (emergency?.status === 'error') noteDegraded();
        return emergency && { ...emergency, floor_hit: false };
      } catch (error) {
        noteDegraded();
        this.logger.warn(`Topic name read failed: ${String(error)}`);
        return { status: 'error' };
      }
    });
  }

  /** The Regions the request sent, for `location.selected`. Read per request: the cached answer is shared. */
  async selectedRegions(
    answer: V2SearchResponseDto,
    ids: readonly string[] | undefined,
  ): Promise<SelectedRegions> {
    const known = new Map<string, RegionSummaryDto>(
      (answer.resolved_location?.regions ?? []).map((r) => [r.id, r]),
    );
    const regions = new Map<string, RegionSummaryDto>();
    const missing: string[] = [];
    for (const id of ids ?? []) {
      const region = known.get(id);
      if (region) regions.set(id, region);
      else missing.push(id);
    }
    if (missing.length === 0) return { regions, lookupFailed: false };
    try {
      const found = await this.regionService.findSummaries(missing);
      return { regions: new Map([...regions, ...found]), lookupFailed: false };
    } catch (error) {
      this.logger.warn(`Selected Region lookup failed: ${String(error)}`);
      return { regions, lookupFailed: true };
    }
  }

  /** One `v2.search` span over the whole pipeline; each step is a child. */
  search(args: {
    headers: HeadersDto;
    query: V2SearchQueryDto;
    body?: SearchResourcesBodyDto;
    rankTrace?: RankTrace;
  }): Promise<V2SearchResponseDto> {
    return withSpan('v2.search', async (span) => {
      const searchConfig = await this.tenantConfig.getSearchConfig(
        args.headers['x-tenant-id'],
      );
      const query = this.withCutoffDefault(args.query, searchConfig);
      const result = await this.runCached({ ...args, query }, span, {
        cutoffWindow: tenantCutoffWindow(searchConfig),
        configFailed: isMarkedNotStorable(searchConfig),
      });
      return isMarkedNotStorable(searchConfig)
        ? markNotStorable(result)
        : result;
    });
  }

  /** Absent `relevance_cutoff`: the tenant setting (default on). An explicit value wins. */
  private withCutoffDefault(
    query: V2SearchQueryDto,
    searchConfig: SearchConfigCache,
  ): V2SearchQueryDto {
    if (query.relevance_cutoff) return query;
    return {
      ...query,
      relevance_cutoff: tenantCutoffWindow(searchConfig) ? 'on' : 'off',
    };
  }

  private async runCached(
    args: Parameters<V2SearchService['search']>[0],
    span: Span,
    {
      cutoffWindow,
      configFailed,
    }: { cutoffWindow: boolean; configFailed: boolean },
  ): Promise<V2SearchResponseDto> {
    const request = cacheRequestOf(args, cutoffWindow);
    const key = answerCacheKey(request);
    const stored = args.rankTrace
      ? undefined
      : await this.answerCache.read(key, args.query.query);
    span.setAttribute('v2.answer_cache_hit', stored !== undefined);
    if (stored) return stored;
    const lists = new RequestLists(
      this.answerCache,
      request,
      args.rankTrace !== undefined,
    );
    const show = (from: RequestLists) =>
      this.runOnLists(args, span, from, { key, configFailed });
    return show(lists).catch((error: unknown) => {
      if (!(error instanceof ListGoneError)) throw error;
      span.setAttribute('v2.list_gone', true);
      return show(lists.decidedAgain());
    });
  }

  private async runOnLists(
    args: Parameters<V2SearchService['search']>[0],
    span: Span,
    lists: RequestLists,
    { key, configFailed }: { key: string; configFailed: boolean },
  ): Promise<V2SearchResponseDto> {
    const savedList = isTextList(args.query)
      ? await lists.read(ALL_RESULTS_TAB)
      : undefined;
    span.setAttribute('v2.saved_list_hit', savedList !== undefined);
    const page = args.query.page ?? 1;
    const { result, degraded, listComplete } = await runTrackingDegraded(() => {
      if (configFailed) noteDegraded();
      return this.run(args, span, lists, savedList);
    }).catch((error: unknown) => throwPageError(error, page));
    span.setAttribute('v2.list_complete', listComplete);
    const asksEmergency = result.clarification.questions.some(
      (q) => q.type === 'emergency',
    );
    if (!args.rankTrace) {
      void lists.save({ complete: listComplete, asksEmergency });
    }
    if (!listComplete) {
      return markNotStorable(incompleteAnswer(result, page, asksEmergency));
    }
    if (degraded || asksEmergency || args.rankTrace) {
      return markNotStorable(result);
    }
    if (!lists.usedSavedList() && !isMarkedNotStorable(result)) {
      void this.answerCache.write(key, result);
    }
    return result;
  }

  private async run(
    {
      headers,
      query: dto,
      body,
      rankTrace,
    }: {
      headers: HeadersDto;
      query: V2SearchQueryDto;
      body?: SearchResourcesBodyDto;
      rankTrace?: RankTrace;
    },
    span: Span,
    lists: RequestLists,
    savedList: SavedList | undefined,
  ): Promise<V2SearchResponseDto> {
    // V2SearchQueryDto guarantees a string: an array or AND/OR object is a 400.
    const text = dto.query;
    const hasText = text.trim().length > 0;
    const lang = headers['accept-language'] || 'en';

    // Only caller-sent needs count as picks. N-X is not a pick. Needs never
    // filter (Lucas 2026-11-12).
    const callerNeeds = dto.needs ?? [];
    const selectedNeeds = withParents(callerNeeds.filter((c) => c !== 'N-X'));

    const retrievalOptionsFor = (
      query: V2SearchQueryDto,
      ranked = text,
      whole = ranked,
    ) => {
      /* eslint-disable @typescript-eslint/no-unused-vars */
      const {
        needs,
        not_needed,
        unanswered,
        crisis,
        urgency,
        clarify,
        town,
        address_distance,
        group_by,
        followers_per_service,
        autocorrect,
        include_pins,
        tabs,
        need_tab,
        ...v1Fields
      } = query;
      /* eslint-enable @typescript-eslint/no-unused-vars */
      const list = ranked.trim() ? resultListOf(query) : undefined;
      return {
        headers,
        query: {
          ...v1Fields,
          // The keyword search and the embedding get the same text form as the
          // classifier: extra spaces and a trailing ? changed the top 10 of 15 of
          // 40 queries even after the models were normalized (ISS-2797, 2026-11-18).
          ...(hasText && { query: modelText(ranked) }),
          query_type: 'hybrid',
          ...oneCutoffOf(query),
          // A browse has nothing to trim, so it stays off.
          ...(!ranked.trim() && { query: '', relevance_cutoff: 'off' }),
        } as SearchResourcesQueryDto,
        rankingVersion: 'v2' as const,
        ...(list && { list }),
        groupBy: group_by,
        ...(followers_per_service !== undefined && {
          followersPerService: followers_per_service,
        }),
        ...(include_pins === 'true' && { withPins: true }),
        ...(selectedNeeds.length > 0 && { selectedNeeds }),
        body,
        ...this.nameReadingsOf(ranked, whole, headers),
      };
    };
    // Everything in retrieval that does not read the classify result starts
    // now, in parallel with the tenant config read, classify and the typed
    // town lookup: the embedding, Redis reads, keyword and vector lists, stats
    // and taxonomy lookup. A failure surfaces inside searchHybrid, where the
    // catch below maps it. An area search resolves its Region after the tenant
    // config read, and the early stage builds its filters without it, so an
    // area search starts nothing early; a typed town that applies drops it.
    const requestOptions = retrievalOptionsFor(dto);
    const earlyStart =
      hasText && !dto.region && !savedList
        ? this.hybridSearch.startEarlyRetrieval(requestOptions)
        : undefined;
    const townRun = this.townRunOf(savedList, dto, headers, () =>
      earlyStart
        ? this.hybridSearch.earlyTownSignals(earlyStart)
        : this.townSignals(dto, headers),
    );
    const townPending = townRun.outcome;

    // `off`: one classify call still runs for the emergency check; the rules
    // engine drops its need and urgency guesses (question 14). getSearchConfig
    // never throws: a missing or unreadable value is an empty object (on).
    const searchConfig = await withSpan('v2.tenant_config', () =>
      this.tenantConfig.getSearchConfig(headers['x-tenant-id']),
    );
    const classifiedText = await this.classifyCorrected(
      { headers, dto, text, searchConfig, typedTown: townRun },
      this.spellingFor(dto, headers, earlyStart),
    );

    // An area search (`region`, PR #313): an unknown Region is a 400 before
    // the search runs. The tenant config read above gives the defaults.
    const townOutcome = await townPending;
    const band = classifiedText.decided.decision.emergency_band;
    const resolution = safeForEmergency(
      townOutcome,
      band,
      classifiedText.decided.rulesRequest,
    );
    const placeOnly = !savedList && isPlaceOnly(text, resolution, band, lang);
    const searched = placeOnly ? text : classifiedText.searched;
    const decided = placeOnly
      ? await this.classifyAndDecide({
          headers,
          dto,
          text: '',
          searchConfig,
        })
      : classifiedText.decided;
    const {
      signals,
      rulesRequest,
      decision,
      needScores,
      modelVersion,
      aiClassification,
      tenantContext,
      eligibility,
    } = decided;
    const corrected = searched !== text;

    const urgencyBoost = urgencyBoostOf(decision, signals);
    const crisisPins = crisisPinsFor(decision, rulesRequest, CRISIS_POOL);

    // clarify=never removes the counting cost (ADR 0039 decision 26).
    const countCodes = dto.clarify === 'never' ? [] : decision.count_codes;
    const countUrgent =
      dto.clarify !== 'never' && rules.wantsUrgencyCount(decision);

    const searchQuery = withTown(dto, resolution);
    const townApplied = resolution?.kind === 'apply';
    const ranked = placeOnly ? '' : rankingText(searched, resolution, lang);
    const restart = townApplied || corrected || ranked !== searched;
    const retrievalOptions = restart
      ? retrievalOptionsFor(searchQuery, ranked, searched)
      : requestOptions;
    const early = restart ? undefined : earlyStart;

    const orgWords = retrievalOptions.nameWords ?? [];

    const { area, resolved } = await resolveArea(
      searchQuery,
      this.regionService,
      this.regionReach,
      async () => searchConfig,
      {
        rankingVersion: 'v2',
        regionDistance: envFlag(
          this.configService.get<string>('V2_REGION_DISTANCE'),
          true,
        ),
      },
    );

    const inState = (pins: CrisisPins) =>
      !area && !searchQuery.coords ? this.withTenantState(pins, headers) : pins;
    const crisisPinsInState = crisisPins && (await inState(crisisPins));

    // The language picks the index. An unknown language has no index; that
    // was a 500 (break run 2026-11-14) and is a caller error.
    span.setAttributes({
      'v2.has_text': hasText,
      'v2.ai_classification': aiClassification,
      'v2.boost_needs': needScores.length,
      'v2.urgency_boost': urgencyBoost?.code ?? 'none',
      'v2.selected_needs': selectedNeeds.length,
      'v2.count_codes': countCodes.length,
      ...(resolution && { 'v2.typed_town': resolution.kind }),
    });

    span.setAttributes({
      'v2.eligibility.status': eligibility.status,
      'v2.eligibility.cause':
        eligibility.status === 'unknown' ? eligibility.cause : 'none',
      'v2.eligibility.code_count':
        eligibility.status === 'ok' ? eligibility.codes.length : 0,
    });

    this.metrics.recordEligibilitySignal(
      eligibility.status === 'ok'
        ? 'ok'
        : ELIGIBILITY_FAILED_CAUSES.has(eligibility.cause)
          ? 'error'
          : 'skipped',
    );

    const textMatch = this.textMatchOf(decided, searched, callerNeeds, lang);

    const hybridCall: HybridCall = {
      ...retrievalOptions,
      ...(early && { early }),
      // The area carries `distance`; ranking stays the same at every radius.
      ...(area && {
        area,
        query: { ...retrievalOptions.query, distance: 0 },
      }),
      needScores,
      ...(crisisPinsInState && { crisisPins: crisisPinsInState }),
      ...(urgencyBoost && { urgencyBoost }),
      ...(countCodes.length > 0 && { countCodes }),
      ...(countUrgent && { countUrgent }),
      ...eligibilityOf(eligibility),
      nullCountsWithoutNeedTags: true,
      ...(lists.decidesAgain && { decidesAgain: true }),
      fusionPlanFor: (judges, crisisPinned) =>
        fusionPlanOf(textMatch(judges, crisisPinned), callerNeeds),
    };
    // The weak-match count call starts from this call minus the text-only
    // parts and every boost (ISS-2867).
    const {
      early: _early,
      urgencyBoost: _urgencyBoost,
      crisisPins: _crisisPins,
      nameWords: _nameWords,
      nameWordsWithPlace: _nameWordsWithPlace,
      eligibility: _eligibility,
      fusionPlanFor: _fusionPlanFor,
      ...withoutEarly
    } = hybridCall;
    void _early;
    void _urgencyBoost;
    void _crisisPins;
    void _nameWords;
    void _nameWordsWithPlace;
    void _eligibility;
    void _fusionPlanFor;
    const tabsWanted =
      (dto.tabs === 'need' || dto.need_tab !== undefined) &&
      selectedNeeds.length > 0;
    const tabDefs = tabsWanted
      ? needTabDefs(selectedNeeds, callerNeeds, needScores).filter(
          (def) => dto.need_tab === undefined || def.key === dto.need_tab,
        )
      : [];
    const shownTab =
      dto.need_tab !== undefined && dto.need_tab !== ALL_RESULTS_TAB;
    const savedMain = crisisPins ? undefined : savedList;
    const savedTabs = await savedTabsOf(lists, crisisPins ? [] : tabDefs);
    const newTabs = newTabsOf(tabDefs, savedTabs);
    if (savedMain && newTabs.length === 0) listAlreadyDecided();
    const batch =
      newTabs.length > 0 && !savedMain
        ? this.hybridSearch.createTabBatch(newTabs.length + 1)
        : undefined;
    const firstPending = withSpan('v2.retrieval', () =>
      this.runSearch(
        {
          ...hybridCall,
          ...(batch && { batch: { batch, party: MAIN_PARTY } }),
          ...(savedMain && { decided: savedMain.list }),
          ...(!shownTab && { rankTrace }),
        },
        headers,
      ),
    );
    const readTabs = async () => {
      const call = {
        hybridCall: { ...hybridCall, ...(shownTab && { rankTrace }) },
        headers,
        defs: tabDefs,
        saved: savedTabs,
      };
      const { result, listComplete } = await runReportingLoss(() =>
        savedMain && newTabs.length > 0
          ? this.runTabsOfSavedMain(call)
          : this.runNeedTabs({ ...call, batch }),
      );
      return { ...result, listComplete };
    };
    const tabRunPending = tabsWanted
      ? withSpan('v2.retrieval.need_tabs', () =>
          dto.need_tab === undefined
            ? readBesideList('need_tabs', readTabs)
            : readTabs(),
        )
      : undefined;
    tabRunPending?.catch(() => undefined);
    const first = await firstPending;
    const {
      judges,
      needCounts: firstCounts,
      urgentCount: firstUrgent,
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      totalCounted: _tc1,
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      serviceTotal: _st1,
      needCountsFailed,
      nameClaim,
      crisisPinned,
      crisisMore,
      crisisPinsFailed,
      groupedBy: firstGroupedBy,
      pins,
      pinsFailed,
      decided: firstDecided,
      ...firstResponse
    } = first;

    // Weak match (ISS-2796, Lucas 2026-11-18): the text found nothing the
    // judges trust. Not weak when the search returned no judges.
    span.setAttribute('v2.crisis_pins', crisisPinned?.length ?? 0);
    const weak = savedMain
      ? savedMain.weak
      : textMatch(judges, (crisisPinned ?? []).length > 0) === 'weak';

    // The fields below are what the response builder reads; each branch sets them.
    let response: Omit<
      HybridSearchResult,
      'needCounts' | 'judges' | 'totalCounted' | 'serviceTotal'
    > = firstResponse;
    let clarifyDecision = decision;
    let partial = isPartial(first);
    let shownPins = weak && callerNeeds.length === 0 ? pins && [] : pins;
    let countsFailed = needCountsFailed === true;
    let groupedBy = firstGroupedBy;
    let counts: rules.SearchCounts = {
      total: countedTotal(first),
      // by_code null means "not counted" (clarify=never, no codes asked, or
      // the count failed): every option is kept. An object means "counted";
      // the search fills 0 for each requested code the aggregation omits.
      by_code: firstCounts ?? null,
      urgent: firstUrgent ?? null,
    };

    if (weak && callerNeeds.length === 0) {
      // No pick yet: no results, and a no_match question. The counts come
      // from a text-free call over the question's need codes.
      clarifyDecision = rules.weakMatchDecision(
        decision,
        rulesRequest,
        tenantContext,
      );
      const pinsWhenEmpty = crisisPinsForEmptyList(decision, CRISIS_POOL);
      const crisisOnly = pinsWhenEmpty
        ? this.runCrisisOnly(
            {
              ...withoutEarly,
              ...eligibilityOf(eligibility),
              crisisPins: await inState(pinsWhenEmpty),
            },
            headers,
          )
        : undefined;
      response = emptyResults(firstResponse);
      groupedBy = undefined;
      counts = { total: 0, by_code: null };
      if (clarifyDecision.count_codes.length > 0) {
        const second = await withSpan('v2.retrieval.weak_counts', () =>
          readBesideList('need_counts', () =>
            this.runSearch(
              {
                ...withoutEarly,
                query: {
                  ...hybridCall.query,
                  query: '',
                  relevance_cutoff: 'off',
                  limit: 1,
                  page: 1,
                } as SearchResourcesQueryDto,
                needScores: [],
                selectedNeeds: undefined,
                withPins: false,
                countCodes: clarifyDecision.count_codes,
              },
              headers,
            ),
          ),
        );
        countsFailed ||= second.needCountsFailed === true || isPartial(second);
        counts = {
          total: countedTotal(second),
          by_code: second.needCounts ?? null,
        };
      }
      const crisisList = await crisisOnly;
      if (crisisList) {
        response = { ...response, search: crisisList.search };
        groupedBy = crisisList.groupedBy;
        shownPins = pins && crisisList.pins;
        partial ||= isPartial(crisisList);
      }
    }

    const tabRun = tabRunPending ? await tabRunPending : undefined;
    if (dto.need_tab !== undefined && tabRun?.failed) noteDegraded();
    if (!crisisPins) {
      const town =
        resolution?.kind === 'apply' && !holdsAddress(resolution)
          ? resolution
          : undefined;
      const keep = (tab: string, list: DecidedList) =>
        lists.keep(tab, { list, weak, town });
      if (firstDecided) keep(ALL_RESULTS_TAB, firstDecided);
      if (tabRun && !tabRun.failed && tabRun.listComplete) {
        for (const [tab, list] of tabRun.decided) keep(tab, list);
      }
    }
    const tabReply =
      tabRun &&
      needTabsReply(
        response.search.hits.hits as V2SearchHitDto[],
        tabRun.tabs,
        dto.need_tab === undefined || dto.need_tab === ALL_RESULTS_TAB
          ? { count: counts.total, facets: response.facets }
          : undefined,
        hasUnansweredArea(decision.needs, [
          ...selectedNeeds,
          ...(rulesRequest.passed_needs ?? []),
        ]),
      );

    // Question rule v1: what the returned hits say about the query. Only the
    // first relevance page is the top of the kept set; on any other page or
    // sort the words held say nothing (only a name counts). A limited locale
    // gets no need question, so no notice either.
    const topPage =
      (dto.page ?? 1) === 1 &&
      (dto.sort ?? 'relevance') === 'relevance' &&
      isFullV2Locale(lang);
    let match: Match | undefined;
    // Read for every answer, also a pick after a weak match: the failed list
    // decided that it was weak.
    const nameFailed = orgWords.length > 0 && nameClaim?.status !== 'ok';
    // No text (browse): no match; finalize reads it as `spread`.
    // A pick after a weak match: the picks lead, so the page says nothing about the text.
    const weakPick = weak && callerNeeds.length > 0;
    if (hasText && !placeOnly && !weakPick) {
      match = matchOf({
        words: rulesRequest.content_words ?? [],
        texts: topPage ? topTexts(response) : [],
        named: (nameClaim?.org_ids.length ?? 0) > 0,
      });
      span.setAttributes({
        'v2.match': match,
        'v2.match.name':
          orgWords.length === 0
            ? 'skipped'
            : nameFailed
              ? 'failed'
              : nameClaim!.veto
                ? `veto_${nameClaim!.veto}`
                : nameClaim!.org_ids.length > 0
                  ? 'named'
                  : 'none',
      });
    }
    const finalizeInput: FinalizeInput = {
      counts,
      ...(match && { match }),
      // The pick has its own results: not the no-results rule.
      weak: weak && !weakPick,
    };
    span.setAttribute(
      'v2.grid_rule',
      rules.gridRule(clarifyDecision, finalizeInput),
    );
    // English passes through unchanged; es vi ru ko am zh-hans get a string table.
    const localized = withSpanSync('v2.rules.finalize', () =>
      localizeClarification(
        rules.finalize(clarifyDecision, finalizeInput),
        lang,
      ),
    );
    // Question contract v2 (on): the engine's own measures stay in the trace,
    // not in the response.
    span.setAttribute(
      'v2.questions',
      localized.questions
        .map((q) =>
          [q.id, q.importance, q.reason, q.value, q.uncertainty].join('|'),
        )
        .join(','),
    );
    const clarification = toContractClarification(localized);

    const requestUrgency = {
      value: decision.urgency.value,
      source: decision.urgency.source,
      state: decision.urgency.state,
    };
    const namedOrg =
      dto.organization_name || placeOnly
        ? undefined
        : namedOrganization(searched, nameClaim);
    const result: V2SearchResponseDto = {
      ...response,
      grouped_by: groupedBy ?? 'location',
      ...(shownPins && { pins: shownPins }),
      ...(tabReply &&
        tabReply.need_tabs.length > 0 && {
          need_tabs: tabReply.need_tabs,
          search: {
            ...response.search,
            hits: { ...response.search.hits, hits: tabReply.hits },
          },
        }),
      ...(tabRun?.failed && { need_tabs_failed: true as const }),
      weak_match: weak,
      ...(namedOrg && { named_organization: namedOrg }),
      ...(partial && { partial: true as const }),
      ...(aiClassification === 'off' && {
        optional_questions_off: true as const,
      }),
      ...(crisisMore &&
        !(weak && callerNeeds.length === 0) &&
        (dto.page ?? 1) === 1 && {
          crisis_more: crisisMore as V2SearchResponseDto['crisis_more'],
        }),
      ...(resolved && { resolved_location: resolved }),
      ...locationFields(dto, resolution),
      ...(corrected && { corrected_query: searched }),
      intent: {
        query: hasText ? text : null,
        ...(dto.taxonomy &&
          dto.taxonomy.length > 0 && {
            taxonomy: dto.taxonomy.map((value) => ({
              value,
              source: 'caller' as const,
            })),
          }),
        needs: decision.needs.map((n) => ({
          value: n.code,
          source: n.source,
          state: n.state,
          ...(n.confidence !== undefined && { confidence: n.confidence }),
          ...needDescription(n.code, { locale: tenantContext.locale }),
          urgency: { ...requestUrgency },
        })),
        urgency: requestUrgency,
      },
      // No top-level emergency block (ADR 0039 Decision 54): the emergency
      // lives only in the emergency question inside `clarification`.
      clarification,
      model_version: modelVersion,
      rules_version: decision.rules_version,
    };
    // A shared cache may store only band none with no emergency question
    // (ADR 0039 Decision 28); the controller's TTL covers the rest.
    // Never cache a degraded result: a failed tenant config read (default
    // settings), a failed name match, or a page or count read that
    // Elasticsearch cut short (the match and the options come from it).
    if (partial) noteDegraded();
    const degraded =
      isMarkedNotStorable(searchConfig) ||
      nameFailed ||
      partial ||
      countsFailed ||
      crisisPinsFailed === true ||
      pinsFailed === true ||
      tabRun?.failed === true ||
      resolution?.failed === true;
    return decision.cacheable && !degraded && !holdsAddress(resolution)
      ? result
      : markNotStorable(result);
  }
}
