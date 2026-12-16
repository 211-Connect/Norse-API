const VOLATILE = new Set([
  'took',
  '_score',
  'max_score',
  '_shards',
  'timestamp',
  'searchId',
  'search_id',
]);

const PLACEHOLDER = /\{(\w+)\}/g;

export function stable(value, ignored = []) {
  if (Array.isArray(value)) return value.map((v) => stable(v, ignored));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .filter((key) => !VOLATILE.has(key) && !ignored.includes(key))
      .sort()
      .map((key) => [key, stable(value[key], ignored)]),
  );
}

export function summarize(body, ignored) {
  if (body?.search?.hits) {
    const { total, hits } = body.search.hits;
    const facets = Array.isArray(body.facets)
      ? Object.fromEntries(
          body.facets.map((f) => [
            f.key,
            f.values.map((v) => `${v.en}=${v.doc_count}`),
          ]),
        )
      : stable(body.facets ?? null);
    return {
      total: typeof total === 'number' ? total : total?.value,
      ids: hits.map((hit) => hit._id),
      facets,
    };
  }
  if (Array.isArray(body?.pins)) {
    return {
      total: body.total,
      pins: body.pins.map((pin) => pin.id).sort(),
    };
  }
  return { body: stable(body, ignored) };
}

export function fill(value, vars) {
  if (Array.isArray(value)) {
    const items = value.map((item) => fill(item, vars));
    return items.includes(undefined) ? undefined : items;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).map(([k, v]) => [
      fill(k, vars),
      fill(v, vars),
    ]);
    return entries.some((pair) => pair.includes(undefined))
      ? undefined
      : Object.fromEntries(entries);
  }
  if (typeof value !== 'string') return value;
  let missing = false;
  const out = value.replace(PLACEHOLDER, (_, name) => {
    if (vars[name] === undefined) missing = true;
    return vars[name];
  });
  return missing ? undefined : out;
}

export function expand(queries) {
  return queries.flatMap((query) =>
    Object.entries(query.vary ?? {}).reduce(
      (list, [param, values]) =>
        list.flatMap((q) =>
          values.map((value) => ({
            ...q,
            id: `${q.id}:${param}=${value}`,
            params: { ...q.params, [param]: value },
          })),
        ),
      [query],
    ),
  );
}

export function varsFrom(body) {
  const hit = body?.search?.hits?.hits?.[0];
  const source = hit?._source ?? {};
  const facet = Array.isArray(body?.facets)
    ? body.facets.find((f) => f.values.length > 0)
    : undefined;
  return Object.fromEntries(
    Object.entries({
      first_id: source.service_at_location_id,
      original_id: source.original_id,
      org_id: source.organization?.id,
      facet_key: facet?.key,
      facet_value: facet?.values[0]?.en,
    }).filter(([, v]) => v !== undefined && v !== null),
  );
}

export function compare(oldRes, newRes, ignored) {
  if (oldRes.status !== newRes.status) {
    return [{ field: 'status', old: oldRes.status, new: newRes.status }];
  }
  const a = summarize(oldRes.body, ignored);
  const b = summarize(newRes.body, ignored);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]))
    .map((field) => ({ field, old: a[field], new: b[field] }));
}

const applies = (rule, site, id) =>
  (!rule.site || rule.site === site) && new RegExp(rule.query).test(id);

export function ignoredKeys(expected, site, id) {
  return expected
    .filter((rule) => rule.ignore && applies(rule, site, id))
    .flatMap((rule) => rule.ignore);
}

export function explain(expected, site, id, field) {
  return expected.find(
    (rule) =>
      !rule.ignore &&
      (!rule.field || rule.field === field) &&
      applies(rule, site, id),
  )?.reason;
}

export function short(before, after) {
  if (Array.isArray(before) && Array.isArray(after)) {
    const i = before.findIndex((v, n) => v !== after[n]);
    const at = i === -1 ? before.length : i;
    return [
      `${before.length} items, [${at}] ${before[at]}`,
      `${after.length} items, [${at}] ${after[at]}`,
    ];
  }
  const a = JSON.stringify(before) ?? 'absent';
  const b = JSON.stringify(after) ?? 'absent';
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const from = Math.max(0, i - 20);
  return [a.slice(from, from + 80), b.slice(from, from + 80)];
}
