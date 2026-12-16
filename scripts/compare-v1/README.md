# v1 old-against-new comparison

Sends the same v1 calls to two running Norse-API servers and reports every difference in result ids, order, totals, facets, pins and response bodies.

```bash
node scripts/compare-v1/compare.mjs --old http://localhost:8211 --new http://localhost:8212 --out report.md
```

Hybrid search order depends on the query embedding, and two calls to the embedding server can give different vectors. Run `embed-cache.mjs` and point both servers at it, so both get the same vector:

```bash
EMBEDDING_UPSTREAM=<real embedding base URL> node scripts/compare-v1/embed-cache.mjs
# on both servers: EMBEDDING_BASE_URL=http://127.0.0.1:8219
```

To measure noise, run old against a second old server first. It must exit 0.

Both servers need the same Elasticsearch, the same CMS Redis (`CMS_REDIS_URL`) and `V2_SEARCH_ENABLED=false`. Give each its own `REDIS_URL` database, so no cached answer crosses over, and set `RATE_LIMIT_MAX` high. The CMS Redis (database 2) needs the site's facet settings, or the facets comparison is empty (the report counts answers with facets). The script only reads.

| File | Content |
|---|---|
| `sites.json` | one entry per site: tenant id and the values for `{town}`, `{coords}`, `{zip}`, `{county}`; `drop` lists params not sent for that site |
| `queries.json` | the calls; `vary` runs each value of a param; `capture` fills `{first_id}`, `{org_id}`, `{facet_key}` from the old answer; `optional` skips a call that fails the same way on both |
| `expected.json` | intended differences: `[{"query": "regex", "field": "ids", "site": "wa", "reason": "PR #123"}]` (`site` and `field` are optional). A rule with `ignore: [keys]` removes those keys from both response bodies first |

Exit code: `0` no unexplained difference, `1` unexplained difference, `2` a call failed the same way on both, or a usage error.

Tests: `node --test scripts/compare-v1/lib.test.mjs`
