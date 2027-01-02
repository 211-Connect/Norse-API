import {
  isBoostableUrgency,
  type HybridSearchService,
} from 'src/search/hybrid-search.service';
import {
  TEXT_ONLY,
  type Fusion,
  type FusionPlan,
} from 'src/search/internal/ranking/fusion-plan';
import {
  MAX_AREA_DISTANCE_MI,
  type AreaFilter,
} from 'src/search/internal/area/area-match';
import { nameWords } from 'src/search/internal/name-match/name-match';
import { contentWords } from 'src/search/internal/text-matching/word-rarity';
import type { SearchResourcesQueryDto } from 'src/search/dto/search-query.dto';
import type { ResolvedLocationDto } from 'src/search/dto/search-response.dto';
import {
  crisisPinsFor,
  crisisPinsForEmptyList,
  type CrisisPins,
} from './crisis-pins';
import { CRISIS_POOL } from './crisis-pool';
import { modelText } from './model-text';
import { pickedNeedsOf } from './need-tabs';
import type { Understanding } from './understanding/understanding.service';
import { languageOf, type V2Request } from './v2-request';
import type { ResultList } from 'src/search/internal/relevance-cutoff/fused-cut';
import * as rules from '../rules';
import type {
  V2RelevanceCutoffValue,
  V2SearchQueryDto,
} from './dto/v2-search-query.dto';
import type { EligibilitySignal } from './eligibility-signal';
import { DEFAULT_ADDRESS_DISTANCE_MI } from './typed-town/address-place';
import { isAddress, type TownOutcome } from './understanding/typed-text';

export type HybridCall = Parameters<HybridSearchService['searchHybrid']>[0];

const LIST_OF_CUTOFF: Partial<
  Record<V2RelevanceCutoffValue, ResultList | undefined>
> = { on: 'best', loose: 'all' };

export const listFromCutoffParameter = (
  query: V2SearchQueryDto,
): ResultList | undefined => LIST_OF_CUTOFF[query.relevance_cutoff ?? 'off'];

/** The search itself knows `on` and `off`; `loose` is `on` with the list All. */
export const oneCutoffOf = (query: V2SearchQueryDto) =>
  query.relevance_cutoff === 'loose' ? { relevance_cutoff: 'on' as const } : {};

const WEAK_TEXT_WEIGHT = 0.25;

const UNSURE_MEANING_WEIGHT = 0.25;

const PICKED_NEED_WEIGHT = 2;

const PICKED_NAME_LIFT_WEIGHT = 1;

const PICKED_PLAN: FusionPlan = {
  textWeight: 1,
  needWeight: PICKED_NEED_WEIGHT,
  nameLiftWeight: PICKED_NAME_LIFT_WEIGHT,
  tieAwareNeeds: true,
  cut: 'always',
};

const WEAK_PLAN: FusionPlan = { textWeight: WEAK_TEXT_WEIGHT, cut: 'never' };

const WORDS_ONLY_PLAN: FusionPlan = {
  ...TEXT_ONLY.plan,
  meaningWeight: UNSURE_MEANING_WEIGHT,
};

/**
 * A sent need leads a weak text. With no picked need, the typed words lead when
 * the meaning is unsure.
 */
export function fusionOf({
  picked,
  answeredNeeds,
  weakUnder,
}: Pick<SearchPlan, 'picked' | 'answeredNeeds' | 'weakUnder'>): Fusion {
  const plan = picked ? PICKED_PLAN : TEXT_ONLY.plan;
  if (!weakUnder) return { plan };
  return {
    plan,
    ...(answeredNeeds && { weak: { under: weakUnder, plan: WEAK_PLAN } }),
    ...(!picked && {
      wordsOnly: { under: weakUnder, plan: WORDS_ONLY_PLAN },
    }),
  };
}

/**
 * A used urgency U-1..U-4 lifts services tagged with that level (ISS-2867).
 * U-0 comes only from the emergency check and has no service weights. Shared
 * by the list and the pins, so both rank the same kept set.
 */
export function urgencyBoostOf(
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

export const eligibilityOf = (
  signal: EligibilitySignal,
): Pick<HybridCall, 'eligibility'> => {
  if (signal.status === 'ok') return { eligibility: { values: signal.codes } };
  return ELIGIBILITY_FAILED_CAUSES.has(signal.cause)
    ? { eligibility: { values: [], unavailable: true } }
    : {};
};

/** How the metric names the read of eligibility. */
export const eligibilityReadOf = (
  signal: EligibilitySignal,
): 'ok' | 'error' | 'skipped' => {
  if (signal.status === 'ok') return 'ok';
  return ELIGIBILITY_FAILED_CAUSES.has(signal.cause) ? 'error' : 'skipped';
};

/** A typed town replaces the place of the request; a typed address is its point. */
export function withTown(
  dto: V2SearchQueryDto,
  town: TownOutcome,
): V2SearchQueryDto {
  if (town.kind !== 'apply') return dto;
  const { centroid } = town.region;
  if (isAddress(town) && centroid) {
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
    region: [town.region.id],
    ...(dto.distance > MAX_AREA_DISTANCE_MI && { distance: 0 }),
  };
}

/** The words that may name an organization. */
const orgWordsOf = (text: string, lang: string): string[] =>
  nameWords(contentWords(text, lang));

/** The words a name is read from: of the ranked text, and of the whole text when the ranked text lacks the typed place. */
export function nameReadingsOf(
  ranked: string,
  whole: string,
  lang: string,
): Pick<HybridCall, 'nameWords' | 'nameWordsWithPlace'> {
  const words = orgWordsOf(ranked, lang);
  if (words.length === 0) return {};
  return {
    nameWords: words,
    ...(ranked !== whole && { nameWordsWithPlace: orgWordsOf(whole, lang) }),
  };
}

/** The part of a v2 query that the search itself reads. */
function searchFieldsOf(query: V2SearchQueryDto) {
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
    ...fields
  } = query;
  /* eslint-enable @typescript-eslint/no-unused-vars */
  return fields;
}

/** The list also reads the pins of its map, when the client asks for both at once. */
export const pinsOf = (
  query: V2SearchQueryDto,
): Pick<HybridCall, 'withPins'> =>
  query.include_pins === 'true' ? { withPins: true } : {};

/** What to search and where, and how a card holds its services: nothing that the text only hints at. */
export function whereOf(
  { headers, body }: Pick<V2Request, 'headers' | 'body'>,
  query: V2SearchQueryDto,
  ranked: string,
): HybridCall {
  const hasWords = ranked.trim().length > 0;
  const list = hasWords ? listFromCutoffParameter(query) : undefined;
  const picked = pickedNeedsOf(query);
  return {
    headers,
    query: {
      ...searchFieldsOf(query),
      query_type: 'hybrid',
      // The keyword search and the embedding get the same text form as the
      // classifier: extra spaces and a trailing ? changed the top 10 of 15 of
      // 40 queries even after the models were normalized (ISS-2797, 2026-11-18).
      // A browse has nothing to trim, so its cutoff stays off.
      ...(hasWords
        ? { query: modelText(ranked), ...oneCutoffOf(query) }
        : { query: '', relevance_cutoff: 'off' }),
    } as SearchResourcesQueryDto,
    ...(list && { list }),
    groupBy: query.group_by,
    ...(query.followers_per_service !== undefined && {
      followersPerService: query.followers_per_service,
    }),
    ...(picked.length > 0 && { selectedNeeds: picked }),
    body,
  };
}

/** The slip that the list and the map both follow. */
export type SearchPlan = {
  /** What to search and where. */
  where: HybridCall;
  /** What the text adds: names, needs and urgency lift services. */
  lifts: Pick<
    HybridCall,
    'nameWords' | 'nameWordsWithPlace' | 'needScores' | 'urgencyBoost'
  >;
  picked: boolean;
  /** The person sent a need or "something else", so a weak text still shows a list. */
  answeredNeeds: boolean;
  /** The judge scores under which the text found nothing that they trust (ISS-2796). */
  weakUnder: rules.JudgeTops | undefined;
  /** Crisis services lead the list. Such a list is never saved or reused. */
  crisisPins: CrisisPins | undefined;
  /** The danger question stands beside an empty list: these services fill it. */
  crisisPinsWhenEmpty: CrisisPins | undefined;
  resolved: ResolvedLocationDto | undefined;
};

export function planOf(
  request: V2Request,
  understood: Understanding,
  query: V2SearchQueryDto,
  { area, resolved }: { area?: AreaFilter; resolved?: ResolvedLocationDto },
): SearchPlan {
  const { decision, rulesRequest, searched, ranked } = understood;
  const lang = languageOf(request);
  const where = whereOf(request, query, ranked);
  const urgencyBoost = urgencyBoostOf(decision, understood.signals);
  return {
    // The area carries `distance`; ranking stays the same at every radius.
    where: area
      ? { ...where, area, query: { ...where.query, distance: 0 } }
      : where,
    lifts: {
      ...nameReadingsOf(ranked, searched, lang),
      needScores: understood.needScores,
      ...(urgencyBoost && { urgencyBoost }),
    },
    picked: where.selectedNeeds !== undefined,
    answeredNeeds: (query.needs ?? []).length > 0,
    weakUnder: rules.weakLimitsOf({
      req: rulesRequest,
      signals: understood.signals,
      ai: understood.aiClassification,
      has_content_word_raw: contentWords(searched, lang).length > 0,
    }),
    crisisPins: crisisPinsFor(decision, rulesRequest, CRISIS_POOL),
    crisisPinsWhenEmpty: crisisPinsForEmptyList(decision, CRISIS_POOL),
    resolved,
  };
}

/** Work that began before the text was understood holds only when the text and the place stayed as typed. */
export const stillHolds = (
  { dto }: V2Request,
  { town, searched, ranked }: Understanding,
): boolean =>
  town.kind !== 'apply' && searched === dto.query && ranked === dto.query;
