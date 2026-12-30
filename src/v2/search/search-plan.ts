import {
  isBoostableUrgency,
  type HybridSearchService,
} from 'src/search/hybrid-search.service';
import { MAX_AREA_DISTANCE_MI } from 'src/search/internal/area/area-match';
import {
  TEXT_ONLY,
  type Fusion,
  type FusionPlan,
} from 'src/search/internal/ranking/fusion-plan';
import type { ResultList } from 'src/search/internal/relevance-cutoff/fused-cut';
import type * as rules from '../rules';
import type {
  V2RelevanceCutoffValue,
  V2SearchQueryDto,
} from './dto/v2-search-query.dto';
import type { EligibilitySignal } from './eligibility-signal';
import type { TownOutcome } from './understanding/typed-text';

export type HybridCall = Parameters<HybridSearchService['searchHybrid']>[0];

const LIST_OF_CUTOFF: Partial<
  Record<V2RelevanceCutoffValue, ResultList | undefined>
> = { on: 'best', loose: 'all' };

export const resultListOf = (query: V2SearchQueryDto): ResultList | undefined =>
  LIST_OF_CUTOFF[query.relevance_cutoff ?? 'off'];

/** The search itself knows `on` and `off`; `loose` is `on` with the list All. */
export const oneCutoffOf = (query: V2SearchQueryDto) =>
  query.relevance_cutoff === 'loose' ? { relevance_cutoff: 'on' as const } : {};

const WEAK_TEXT_WEIGHT = 0.25;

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

/** A sent need leads a weak text, so only a search with sent needs has `weakUnder`. */
export function fusionOf({
  picked,
  weakUnder,
}: {
  picked: boolean;
  weakUnder?: rules.JudgeTops;
}): Fusion {
  return {
    plan: picked ? PICKED_PLAN : TEXT_ONLY.plan,
    ...(weakUnder && { weak: { under: weakUnder, plan: WEAK_PLAN } }),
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

export const ELIGIBILITY_FAILED_CAUSES: ReadonlySet<string> = new Set([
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

/** The query the search runs: a typed town replaces `region`. */
export function withTown(
  dto: V2SearchQueryDto,
  resolution: TownOutcome | undefined,
): V2SearchQueryDto {
  if (resolution?.kind !== 'apply') return dto;
  return {
    ...dto,
    coords: undefined,
    region: [resolution.region.id],
    ...(dto.distance > MAX_AREA_DISTANCE_MI && { distance: 0 }),
  };
}
