export function serviceKeyOf(id: string, source: unknown): string {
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
  copiesNearestFirst?: readonly string[];
  docRank: ReadonlyMap<string, number>;
  seenCopies: readonly string[];
}): string {
  const { key, copiesNearestFirst, docRank, seenCopies } = args;
  if (copiesNearestFirst && copiesNearestFirst.length > 0) {
    return copiesNearestFirst[0];
  }
  let best: string | undefined;
  for (const id of seenCopies) {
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
