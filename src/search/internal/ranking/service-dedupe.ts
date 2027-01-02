import { createHash } from 'node:crypto';
import { wordsOfEveryLanguage } from '../text-matching/words';

export const FOLLOWERS_PER_GROUP_ADDRESS = 3;
export const FOLLOWERS_PER_GROUP_REGION = 10;
export const SHOWN_LOCATION_SHARE = 0.25;
export const PINS_PER_GROUP = 11;
export const FOLLOWER_MAX_METERS = 50 * 1609.344;

export const SERVICE_KEY_SOURCE = [
  'service_id',
  'service.name',
  'service.summary',
  'service.description',
  'summary',
  'organization.name',
];

const ORG_STOP_WORDS = wordsOfEveryLanguage('organization');

function normalizeText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFKD')
    .replace(/[^\x00-\x7f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function organizationCore(value: unknown): string {
  if (typeof value !== 'string') return '';
  const withoutPlace = value
    .replace(/\s+in\s+[\p{Lu}][\p{L}\p{N}_ .&'-]*$/u, '')
    .replace(
      /'s\s+[\w .&-]*\b(office|branch|center|centre|clinic|location)$/i,
      '',
    );
  return normalizeText(withoutPlace)
    .split(' ')
    .filter((word) => word.length > 0 && !ORG_STOP_WORDS.has(word))
    .join(' ');
}

type KeySource = {
  service_id?: unknown;
  summary?: unknown;
  service?: {
    name?: unknown;
    summary?: unknown;
    description?: unknown;
  } | null;
  organization?: { name?: unknown } | null;
};

export function contentKeyOf(source: unknown): string | undefined {
  const s = source as KeySource | null | undefined;
  const name = normalizeText(s?.service?.name);
  const org = organizationCore(s?.organization?.name);
  if (name === '' || org === '') return undefined;
  const summaryText = normalizeText(
    typeof s?.summary === 'string' && s.summary !== ''
      ? s.summary
      : s?.service?.summary,
  );
  const summary =
    summaryText !== '' ? summaryText : normalizeText(s?.service?.description);
  if (summary === '') return undefined;
  const summaryHash = createHash('sha1')
    .update(summary)
    .digest('hex')
    .slice(0, 12);
  return `c:${name}\u0001${org}\u0001${summaryHash}`;
}

export function publicGroupKey(tenantId: string, key: string): string {
  return createHash('sha1')
    .update(`${tenantId}\u0001${key}`)
    .digest('hex')
    .slice(0, 12);
}

export function serviceKeyOf(id: string, source: unknown): string {
  const content = contentKeyOf(source);
  if (content !== undefined) return content;
  const serviceId = (source as { service_id?: unknown } | null | undefined)
    ?.service_id;
  return typeof serviceId === 'string' && serviceId.length > 0 ? serviceId : id;
}

export function toServiceList(
  ids: readonly string[],
  keys: ReadonlyMap<string, string>,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    const key = keys.get(id) ?? id;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

export function toServiceItemWeights(
  ids: readonly string[],
  keys: ReadonlyMap<string, string>,
  weights?: ReadonlyMap<string, number>,
): Map<string, number> | undefined {
  if (weights === undefined) return undefined;
  const out = new Map<string, number>();
  for (const id of ids) {
    const key = keys.get(id) ?? id;
    if (out.has(key)) continue;
    const weight = weights.get(id);
    if (weight !== undefined) out.set(key, weight);
  }
  return out;
}

export function pickShown(args: {
  key: string;
  locationsNearestFirst?: readonly string[];
  docRank: ReadonlyMap<string, number>;
  seenLocations: readonly string[];
}): string {
  const { key, locationsNearestFirst, docRank, seenLocations } = args;
  if (locationsNearestFirst && locationsNearestFirst.length > 0) {
    return locationsNearestFirst[0];
  }
  let best: string | undefined;
  for (const id of seenLocations) {
    if (best === undefined) {
      best = id;
      continue;
    }
    const rank = docRank.get(id);
    const bestRank = docRank.get(best);
    if (rank !== undefined && (bestRank === undefined || rank < bestRank)) {
      best = id;
    }
  }
  return best ?? key;
}

export interface FoldPagePlan {
  start: number;
  count: number;
  takes: number[];
}

function dealFollowers(
  available: number[],
  budget: number,
  cap: number,
): number[] {
  const takes = available.map(() => 0);
  let left = budget;
  for (let round = 1; round <= cap && left > 0; round++) {
    for (let i = 0; i < available.length && left > 0; i++) {
      if (available[i] >= round) {
        takes[i] += 1;
        left -= 1;
      }
    }
  }
  return takes;
}

function planOnePage(
  available: number[],
  start: number,
  limit: number,
  cap: number,
  minLeaders: number,
): FoldPagePlan {
  const remaining = available.length - start;
  let count = Math.min(
    Math.max(Math.ceil(limit * SHOWN_LOCATION_SHARE), minLeaders),
    remaining,
    limit,
  );
  for (;;) {
    const takes = dealFollowers(
      available.slice(start, start + count),
      limit - count,
      cap,
    );
    const entries = count + takes.reduce((sum, take) => sum + take, 0);
    if (entries >= limit || count >= remaining) {
      return { start, count, takes };
    }
    count += 1;
  }
}

export function planFoldPage(args: {
  available: number[];
  limit: number;
  cap: number;
  page: number;
  leadingCount?: number;
}): FoldPagePlan {
  const { available, limit, cap, page, leadingCount = 0 } = args;
  let plan = planOnePage(available, 0, limit, cap, leadingCount);
  for (let p = 2; p <= page; p++) {
    const end = plan.start + plan.count;
    if (end >= available.length) {
      return { start: end + (page - p) * limit, count: limit, takes: [] };
    }
    plan = planOnePage(available, end, limit, cap, 0);
  }
  return plan;
}

export function countFoldEntries(args: {
  available: number[];
  limit: number;
  cap: number;
  leadingCount?: number;
}): number {
  const { available, limit, cap, leadingCount = 0 } = args;
  let total = 0;
  let start = 0;
  let minLeaders = leadingCount;
  while (start < available.length) {
    const plan = planOnePage(available, start, limit, cap, minLeaders);
    total += plan.count + plan.takes.reduce((sum, take) => sum + take, 0);
    start += plan.count;
    minLeaders = 0;
  }
  return total;
}
