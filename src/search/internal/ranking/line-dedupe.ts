type ContactSource = { phone?: unknown; url?: unknown };

const MIN_PHONE_DIGITS = 10;

function phoneKey(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const all = value.replace(/\D+/g, '');
  const digits = all.length === 11 && all.startsWith('1') ? all.slice(1) : all;
  return digits.length >= MIN_PHONE_DIGITS ? `p:${digits}` : undefined;
}

function urlKey(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  try {
    const parsed = new URL(
      /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`,
    );
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const path = parsed.pathname.replace(/\/+$/, '');
    return path === '' ? undefined : `u:${host}${path.toLowerCase()}`;
  } catch {
    return undefined;
  }
}

export function contactKeysOf(source: unknown): string[] {
  const s = source as ContactSource | null | undefined;
  return [phoneKey(s?.phone), urlKey(s?.url)].filter(
    (key): key is string => key !== undefined,
  );
}

export function dropRepeatedLines(
  ids: readonly string[],
  sources: ReadonlyMap<string, unknown>,
  serviceOf: (id: string) => string | undefined = () => undefined,
): string[] {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const id of ids) {
    const service = serviceOf(id);
    const keys = [
      ...contactKeysOf(sources.get(id)),
      ...(service === undefined ? [] : [`s:${service}`]),
    ];
    if (keys.some((key) => seen.has(key))) continue;
    for (const key of keys) seen.add(key);
    kept.push(id);
  }
  return kept;
}
