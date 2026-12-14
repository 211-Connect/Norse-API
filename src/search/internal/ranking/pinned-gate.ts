/**
 * v2 pinned gate (Lucas 2026-11-18). A pinned service leads only when it
 * matches the query well: its relevance reaches a fraction of the best
 * non-pinned relevance. Otherwise it gets no pinned bonus at all.
 */

import type { PinnedResourcesMode } from '../../../cms-config/types';

/** Fraction of the best non-pinned score (distance included) a pinned service must reach to lead (v2). Lucas 2026-12-09 option B: 0.955 (was 0.85); wa211, 38 queries x 3 towns: 10 searches lift, none far. Margins are thin: Bellingham Pasco 0.954, SVdP Seattle 0.967. */
export const PINNED_GATE_FRACTION = 0.955;
export const CRISIS_PINNED_GATE_FRACTION = 0.85;
/** Max pinned hits the gate request reads (top_hits size limit is 100). */
export const PINNED_GATE_MAX_HITS = 100;
/** Constant added to gated pinned services on the summed path so they lead; real hybrid scores stay far below it. */
export const PINNED_GATE_TIER_BOOST = 10_000;

export type PinnedGateHit = { id: string; score: number };

/**
 * Ids of the pinned hits whose score reaches `fraction` x `topOtherScore`,
 * best first (score descending, then id ascending). Empty when the best
 * non-pinned score is not a positive number.
 */
export function selectGatedPinnedIds(
  pinned: PinnedGateHit[],
  topOtherScore: number,
  fraction = PINNED_GATE_FRACTION,
): string[] {
  if (!Number.isFinite(topOtherScore) || topOtherScore <= 0) return [];
  const threshold = fraction * topOtherScore;
  const kept = pinned
    .filter(
      (hit) =>
        Number.isFinite(hit.score) && hit.score > 0 && hit.score >= threshold,
    )
    .sort((a, b) =>
      b.score !== a.score
        ? b.score - a.score
        : a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0,
    );
  return [...new Set(kept.map((hit) => hit.id))];
}

/**
 * True when the v2 query path drops the pinned bonus and the gate decides
 * the lead: v2, a ranked request and a non-empty query.
 */
export function pinnedGateUsesQuery(args: {
  v2: boolean;
  rank: boolean;
  queryStr: string;
}): boolean {
  return args.v2 && args.rank && args.queryStr.trim().length > 0;
}

/**
 * In v2 the tenant `pinned_resources_mode` has two states only (Lucas
 * 2026-11-18): `care` (boost or top) and `do_not_care` (ignore). The boost/top
 * difference does not change any v2 request.
 */
export type V2PinnedState = 'care' | 'do_not_care';

export function v2PinnedState(mode: PinnedResourcesMode): V2PinnedState {
  return mode === 'ignore' ? 'do_not_care' : 'care';
}

/**
 * The pinned mode a v2 ranked request builds with (Lucas 2026-11-18). Do not
 * care: `ignore`. A non-empty query: `ignore`, because the gate decides the
 * lead. Browse (empty query): `top` for relevance or no sort, so boost and top
 * build the same request; an explicit sort wins and gets `ignore`.
 */
export function v2RankingPinnedMode(args: {
  mode: PinnedResourcesMode;
  queryStr: string;
  sort: string | undefined;
}): PinnedResourcesMode {
  if (v2PinnedState(args.mode) === 'do_not_care') return 'ignore';
  if (args.queryStr.trim().length > 0) return 'ignore';
  return (args.sort ?? 'relevance') === 'relevance' ? 'top' : 'ignore';
}

/** Miles past which a pinned service counts as far when the request names no radius. */
export const FAR_PIN_DEFAULT_MILES = 25;
/** Near results that rank before the first far pinned service. */
export const FAR_PIN_AFTER_NEAR = 2;
const METERS_PER_MILE = 1609.344;

/**
 * Pin locality (Lucas, David call 2026-12-01). A named or gated pinned service
 * farther than the search radius from the searcher does not take rank 1: it
 * ranks after the first FAR_PIN_AFTER_NEAR other results. Crisis pins stay
 * first, in place. A pin with no known distance (no map point) is not far.
 * Returns `ordered` unchanged when no pin is far.
 */
export function demoteFarPins(args: {
  ordered: string[];
  crisisIds: string[];
  pinIds: string[];
  meters: Map<string, number>;
  radiusMiles: number;
}): string[] {
  const { ordered, crisisIds, pinIds, meters, radiusMiles } = args;
  const limit =
    (radiusMiles > 0 ? radiusMiles : FAR_PIN_DEFAULT_MILES) * METERS_PER_MILE;
  const crisis = new Set(crisisIds);
  const far = new Set(
    pinIds.filter((id) => {
      const m = meters.get(id);
      return !crisis.has(id) && m !== undefined && m > limit;
    }),
  );
  if (far.size === 0) return ordered;
  const head = ordered.filter((id) => crisis.has(id));
  const rest = ordered.filter((id) => !crisis.has(id) && !far.has(id));
  const farInOrder = ordered.filter((id) => far.has(id));
  return [
    ...head,
    ...rest.slice(0, FAR_PIN_AFTER_NEAR),
    ...farInOrder,
    ...rest.slice(FAR_PIN_AFTER_NEAR),
  ];
}

/**
 * One pin slot per service: keeps the first id of each service key, in order.
 * An id with no known key keeps its own slot. An id in `keep` is never dropped
 * (crisis pins have their own selection) but still claims its service key.
 */
export function foldPinsByService(
  ids: string[],
  keyOf: (id: string) => string | undefined,
  keep: ReadonlySet<string> = new Set(),
): string[] {
  const seen = new Set<string>();
  return ids.filter((id) => {
    const key = keyOf(id);
    if (key === undefined) return true;
    const first = !seen.has(key);
    seen.add(key);
    return first || keep.has(id);
  });
}
