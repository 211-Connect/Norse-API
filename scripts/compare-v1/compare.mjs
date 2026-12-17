import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  compare,
  expand,
  explain,
  ignoredKeys,
  fill,
  short,
  varsFrom,
} from './lib.mjs';

const here = (name) => new URL(name, import.meta.url);

const { values: args } = parseArgs({
  options: {
    old: { type: 'string' },
    new: { type: 'string' },
    sites: { type: 'string' },
    queries: { type: 'string' },
    expected: { type: 'string' },
    site: { type: 'string', multiple: true },
    out: { type: 'string' },
  },
});

if (!args.old || !args.new || args.old === args.new) {
  console.error(
    'usage: node compare.mjs --old URL --new URL [--sites f] [--queries f] [--expected f] [--site id] [--out report.md]',
  );
  process.exit(2);
}

const load = (path, fallback) =>
  JSON.parse(readFileSync(path ?? here(fallback), 'utf8'));
const sites = load(args.sites, './sites.json').filter(
  (s) => !args.site || args.site.includes(s.name),
);
const queries = load(args.queries, './queries.json');
const unknown = (args.site ?? []).filter(
  (n) => !sites.some((s) => s.name === n),
);
if (unknown.length || !sites.length || !queries.length) {
  console.error(
    `nothing to run for: ${unknown.join(', ') || 'sites or queries'}`,
  );
  process.exit(2);
}
const expected = load(args.expected, './expected.json');

async function call(base, site, query) {
  const locale = query.locale ?? 'en';
  const url = new URL(base.replace(/\/$/, '') + query.path);
  const params = { ...query.params, tenant_id: site.tenant, locale };
  for (const [key, value] of Object.entries(params)) {
    for (const item of [value].flat()) url.searchParams.append(key, item);
  }
  try {
    const res = await fetch(url, {
      method: query.body ? 'POST' : 'GET',
      headers: {
        'x-tenant-id': site.tenant,
        'accept-language': locale,
        'x-api-version': '1',
        ...(query.body && { 'content-type': 'application/json' }),
      },
      body: query.body && JSON.stringify(query.body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    return { status: res.status, body };
  } catch (error) {
    return { status: `no response (${error.name})`, body: null };
  }
}

const without = (query, drop = []) => ({
  ...query,
  params: Object.fromEntries(
    Object.entries(query.params).filter(([key]) => !drop.includes(key)),
  ),
});

const ok = (res) => typeof res.status === 'number' && res.status < 300;
const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');

const report = [`# v1 compare: ${args.old} (old) against ${args.new} (new)`];
let unexplained = 0;
let broken = 0;

for (const site of sites) {
  const vars = { ...site.vars };
  const rows = [];
  const skipped = [];
  let ran = 0;
  let empty = 0;
  let searches = 0;
  const sent = new Set();
  let faceted = 0;
  for (const template of expand(queries)) {
    const query = fill(without(template, site.drop), vars);
    if (!query) {
      skipped.push(`${template.id} (no value for a placeholder)`);
      continue;
    }
    const request = JSON.stringify({
      ...query,
      id: undefined,
      optional: undefined,
    });
    if (sent.has(request)) {
      skipped.push(`${query.id} (same request as an earlier one)`);
      continue;
    }
    sent.add(request);
    const [a, b] = [
      await call(args.old, site, query),
      await call(args.new, site, query),
    ];
    if (query.capture && ok(a)) Object.assign(vars, varsFrom(a.body));
    if (!ok(a) && !ok(b) && a.status === b.status) {
      if (query.optional?.includes(a.status)) {
        skipped.push(`${query.id} (both ${a.status})`);
        continue;
      }
      broken++;
      rows.push([query.id, 'both failed', a.status, b.status, 'ERROR']);
      continue;
    }
    ran++;
    if (a.body?.facets?.length) faceted++;
    if (a.body?.search?.hits) {
      searches++;
      if (!a.body.search.hits.hits.length) empty++;
    }
    const ignored = ignoredKeys(expected, site.name, query.id);
    for (const diff of compare(a, b, ignored)) {
      const reason = explain(expected, site.name, query.id, diff.field);
      if (!reason) unexplained++;
      rows.push([
        query.id,
        diff.field,
        ...short(diff.old, diff.new),
        reason ? `intended: ${reason}` : 'UNEXPLAINED',
      ]);
    }
  }
  if (searches === empty) {
    broken++;
    rows.push(['(site)', 'no search returned a result', '', '', 'ERROR']);
  }
  const summary = `${site.name}: ${ran} compared, ${rows.length} differences or errors, ${skipped.length} skipped, ${empty} with no results, ${faceted} with facets`;
  console.log(summary);
  report.push('', `## ${site.name}`, '', summary);
  if (site.drop) report.push('', `Params not sent: ${site.drop.join(', ')}`);
  if (skipped.length) report.push('', `Skipped: ${skipped.join('; ')}`);
  if (rows.length) {
    report.push(
      '',
      '| query | field | old | new | verdict |',
      '|---|---|---|---|---|',
    );
    report.push(...rows.map((r) => `| ${r.map(cell).join(' | ')} |`));
  }
}

const code = unexplained ? 1 : broken ? 2 : 0;
report.push(
  '',
  `Unexplained differences: ${unexplained}. Failed on both: ${broken}. Exit ${code}.`,
);
console.log(report.at(-1));
if (args.out) writeFileSync(args.out, `${report.join('\n')}\n`);
process.exit(code);
