# Research: listing every resource id for a tenant (ISS-2679)

Measured 2026-12-07 (US night), for the resource sitemap in Norse: a Payload
job fetches a tenant's full resource id list on a schedule, caches it in Redis
with a version key, and `/sitemaps/resources-{n}.xml` is built only from that
cache. Nothing on Norse's request path calls Norse-API or MongoDB.

This is the measurement and recommendation behind the endpoint. The endpoint
as built is documented in [../resource-id-listing.md](../resource-id-listing.md);
the sketch below predates it (the built route is `GET /internal/resources/ids`).

## Decisions (Michał, 2026-12-09)

- **`lastmod` comes from `_sync.contentChangedAt`**, not `updatedAt`.
- **Shared records stay in each tenant's sitemap**, under that tenant's own
  URL; no cross-domain canonical.
- **Re-keys (ISS-2514/2517)** need nothing special: old ids redirect, and the
  next job run lists the new ones.
- The covering index is expected to be
  `{tenant_id: 1, serviceAtLocationId: 1, '_sync.contentChangedAt': 1}`, and
  the field and index are expected to be written by the loader.
- **Rollout:** the field and the covering index land on every tenant within
  the next few days. Design as if `_sync.contentChangedAt` is defined for all
  tenants. A record without it is still listed (and still in the sitemap);
  it just gets no `lastmod`.
- **Backfill date is fine:** records whose `contentChangedAt` is the backfill
  time (2026-12-09 for `06f86a2b`) show that date as `lastmod`; no special
  handling.

**Checked 2026-12-09, read-only: the field is rolling out, the index is not.**

- **Index: not there.** `search_engine.resources` still has the six indexes
  listed below, and no index in any database on the cluster has a key
  mentioning `_sync` or `contentChangedAt` (every collection's `listIndexes`
  was checked).
- **Field: present on tenant `06f86a2b-c060-4374-8aca-3d70b280cb24`**, on all
  13,983 of its records, as a **BSON Date**, beside `_sync.contentHash`
  (SHA-256 hex). Every value is dated 2026-12-09 (around 11:39 UTC), so it is
  the backfill time, not a real content change. Until content actually
  changes, `lastmod` will read "today" for the whole tenant.
- **Field: not yet on WA211, WRHL or MBOA.** 0 of 468 WRHL records have it,
  none of WA211's 15,677 has a `_sync` object (a `limit: 1` probe over the
  whole tenant, 9.8 s), and MBOA's sampled records have none.

Walk of `06f86a2b` on the existing index, projecting
`serviceAtLocationId` and `_sync.contentChangedAt` (pages of 5,000, 200 ms
pauses):

| | `06f86a2b` |
| --- | --- |
| Count | 13,983 in 189 ms |
| Plan | `IXSCAN(tenant_id_1_serviceAtLocationId_1) → FETCH → PROJECTION_DEFAULT` |
| Server time, first 5,000 rows | 356 ms |
| Full walk (client, incl. pauses) | 10.5 s (pages 5.0 / 2.7 / 2.4 s) |
| JSON payload | 1.2 MB (92 B/row) |
| Rows missing the field / not a Date | 0 / 0 |
| Duplicate ids | 0 |

The 356 ms server time is far below WA211's 4,354 ms for the same page size,
most likely because the backfill had just rewritten these documents and they
were still in the cache. It is not what a cold nightly run will see; the
covering index is still what makes the cost predictable.

The endpoint can be built now: key on `serviceAtLocationId`, return
`_sync.contentChangedAt` when present and `null` otherwise, and hint the
covering index once it exists.

## Verdict: go, with one index

- A full id list for WA211 (15,677 resources) takes **~19 s** today and
  **~2 s of server time with one extra index**. The largest tenant measured,
  MBOA (63,151), takes **~120 s** today and **~0.2 s of server time** with the
  index. The output is small: ~81 bytes per row as JSON, so 1.2 MB for WA211
  and 4.9 MB for MBOA.
- The existing `{tenant_id: 1, serviceAtLocationId: 1}` index already gives a
  correct, tenant-scoped keyset walk. Without the `lastmod` field in that index, each
  row costs a full document fetch (~1–1.3 ms each, documents average ~18 KB).
  That is ~90 MB of document reads per 5,000-row page, all of it through the
  same cache the live search traffic uses.
- **Add `{tenant_id: 1, serviceAtLocationId: 1, '_sync.contentChangedAt': 1}`** so the query
  is covered (`PROJECTION_COVERED`, 0 documents examined). Measured as a
  covered ids-only walk on the existing index: 16 ms of server time per
  5,000 rows.
- Run nightly per tenant, one tenant at a time, the covered query is cheap
  enough to sit next to live traffic. Without the index it is workable for
  WA211 but unpleasant for MBOA-sized tenants (2 minutes of document reads).

## Where resources live

| What | Where |
| --- | --- |
| Collection | `search_engine.resources`, one document per service-at-location ([resource.schema.ts](../../src/common/schemas/resource.schema.ts)) |
| Tenant | `tenant_id` (string UUID) on every document |
| URL id | `serviceAtLocationId`, used by `/[locale]/search/<id>` and resolved first by `ResourceService.findResourceBySalId`. In all three tenants sampled, `_id === serviceAtLocationId` and `_id` is a string, but some tenants (UWGKC, SCC) store an ObjectId `_id`, so key on `serviceAtLocationId`, not `_id`. |
| `lastmod` | **`_sync.contentChangedAt`** (decided; not on production yet, see Decisions). Measured stand-in: `updatedAt`, stored as an **ISO string** (`"2026-12-04T22:07:30Z"`), not a BSON Date. Present on every WA211 and MBOA document; **absent on every WRHL document**. `createdAt` and `last_assured_date` are absent everywhere sampled. |

### Indexes on `resources` today

`_id_`, `tenant_id_1`, `tenantId_1` (a stray index on a field the schema does
not have), `originalId_1`, `serviceAtLocationId_1`,
`tenant_id_1_serviceAtLocationId_1`.

### Tenant scoping and shared records

Shared records are **copied per tenant**: the same `serviceAtLocationId` is
stored once under each tenant that receives it, each copy with its own
`tenant_id`. A probe of 200 ids per tenant across all tenants:

| Tenant | ids found under 1 tenant | 2 | 3 | 4 | 5 | 6 |
| --- | --- | --- | --- | --- | --- | --- |
| WA211 | 0 | 102 | 26 | 52 | 19 | 1 |
| MBOA | 2 | 198 | | | | |
| WRHL | 200 | | | | | |

So `{tenant_id: X}` already returns the tenant's own **and** shared records;
the sitemap needs no second source. The `fallback_no_tenant` tier in
`ResourceService` serves ids a tenant does *not* hold, and those pages should
not be in that tenant's sitemap.

The keyset walk returned no duplicate ids within a tenant (WA211 15,677 of
15,677 distinct, MBOA 63,151 of 63,151, WRHL 468 of 468).

## Measurements

Script: a throwaway Node script using the Mongo driver bundled with Mongoose
(not committed). Reads only: `listIndexes`, `countDocuments`, a projected
`find`, `explain`, and a 200-id `aggregate`. `readPreference:
secondaryPreferred`, `maxTimeMS: 30000`, pages of 5,000, a 200 ms pause
between pages, one tenant at a time.

Client times below include the network from a laptop to the DigitalOcean
cluster (sfo3); the `explain` server times are what an in-cluster Norse-API
would see.

### Query

```js
// first page: serviceAtLocationId: { $type: 'string' }; then $gt the last id seen
db.resources.find(
  { tenant_id: T, serviceAtLocationId: { $gt: lastId } },
  { _id: 0, serviceAtLocationId: 1, '_sync.contentChangedAt': 1 },
).sort({ serviceAtLocationId: 1 }).limit(5000)
 .hint({ tenant_id: 1, serviceAtLocationId: 1 })
```

### Results (current indexes, documents fetched)

| | WA211 | MBOA | WRHL |
| --- | --- | --- | --- |
| Tenant id | `bad518d2-…-17b48f2f384e` | `b7ba6ff5-…-dcb0ce27542f` | `79f5a488-…-fdb0e980ecef` |
| Count (`countDocuments`, `tenant_id_1`) | 15,677 in 238 ms | 63,151 in 271 ms | 468 in 215 ms |
| Plan | `IXSCAN(tenant_id_1_serviceAtLocationId_1) → FETCH → PROJECTION_SIMPLE` | same | same |
| Server time, first 5,000 rows (`explain`) | 4,354 ms | 6,526 ms | 6 ms (468 rows) |
| Pages | 4 | 13 | 1 |
| Page time (client) min / p50 / max | 1.2 / 6.3 / 8.0 s | 2.5 / 9.3 / 11.9 s | 0.6 s |
| Full walk (client, incl. pauses) | **18.8 s** | **120.5 s** | 0.6 s |
| JSON payload | 1.2 MB (81 B/row) | 4.9 MB (81 B/row) | 29 KB (63 B/row) |
| Peak RSS / heap (whole list in memory) | 93 / 24 MB | 149 / 43 MB | 73 / 15 MB |
| Rows without `updatedAt` | 0 | 0 | 468 (all) |
| `updatedAt` range | 2026-01-05 → 2026-12-07 | 2025-10-22 → 2026-12-06 | — |

### Covered walk (ids only, existing index, no documents fetched)

Stands in for the proposed index: the same walk projecting only
`serviceAtLocationId`.

| | WA211 | MBOA |
| --- | --- | --- |
| Plan | `IXSCAN → PROJECTION_COVERED`, 0 docs examined | same |
| Server time, first 5,000 rows | 15 ms | 16 ms |
| Full walk (client, incl. 200 ms pauses) | 7.9 s | 20.5 s |
| Page time (client) | 0.6–2.3 s | 1.3–1.7 s |

Client page times here are almost all network round trips to the cluster;
from inside the cluster expect well under a second for a whole tenant.

### What does not work

- **Keyset on `_id`.** There is no `{tenant_id, _id}` index, so the planner
  walks `_id_` for the whole collection and fetches each document to test
  `tenant_id`. For WA211 the first page of 5,000 examined 128,757 documents
  and took **120.8 s** (the `explain` ignored the 30 s `maxTimeMS`). It also
  breaks on tenants with ObjectId `_id`s, because `$gt` on a string does not
  match ObjectIds. Not repeated for the other tenants.
- **Counting missing fields** (`{tenant_id, updatedAt: null}`) on MBOA hit
  the 30 s limit: it fetches every document. Missing `updatedAt` was counted
  during the walk instead.
- **`/search`.** Elasticsearch caps `from + size` at 10,000, so paging the
  search endpoint cannot list WA211's 15,677 resources, let alone MBOA's.

## Recommended endpoint

### Index (prerequisite)

```js
db.resources.createIndex(
  { tenant_id: 1, serviceAtLocationId: 1, '_sync.contentChangedAt': 1 },
  { name: 'tenant_id_1_serviceAtLocationId_1__sync.contentChangedAt_1' },
)
```

It is a strict extension of `tenant_id_1_serviceAtLocationId_1`, which can be
dropped once nothing else hints it. Build it outside US daytime. The loader
owns it (see Decisions); not present as of 2026-12-09.

### Shape

`GET /v1/resources/ids` — tenant-scoped (`x-tenant-id` required, via the
global `TenantMiddleware`/`TenantScopeGuard`), paginated by an opaque cursor.

- **Query:** `cursor` (optional, opaque, from the previous page's
  `nextCursor`), `limit` (optional, default 5,000, max 10,000).
- **Response:** `{ items: [{ id, contentChangedAt }], nextCursor }`.
  `nextCursor` is `null` on the last page. `contentChangedAt` comes from
  `_sync.contentChangedAt`, optional and nullable (absent until the loader
  writes it). Normalize it to ISO 8601 with a `Z`; sitemaps accept that as
  `lastmod`.
- **Cursor:** base64 of the last `serviceAtLocationId`. Keyset, not offset:
  each page is an index seek, and a reload between pages cannot skip or
  repeat rows the way offsets can (a reload *can* add or drop ids between
  pages; the job tolerates that because the next nightly run fixes it).
- **No `total`.** The job does not need it, and a `countDocuments` per page
  is wasted work. If wanted, return it on the first page only (238–271 ms).
- **Service:** `find` with the projection above, `.hint()` on the new index,
  `.lean()`, `maxTimeMS` (e.g. 10 s) mapped to `503` on timeout and `502` on
  other failures via `common/elasticsearch/es-call.ts`-style mapping.
- **No caching in Norse-API.** The Payload job is the only caller and caches
  the result itself.

### Internal or gateway-published?

**Internal first**: `InternalApiGuard` (`x-internal-api-key`), still
tenant-scoped with `x-tenant-id`, and left out of the public Swagger document
the way `service/internal` and `analytics/internal` are. The only consumer is
Norse's Payload job, and a full-tenant id dump is a scraping aid if it is
published. Publish it through the gateway later only if an external client
asks. If Norse's SDK generator must see it, it needs to be in a spec Norse
reads; decide that before implementing.

### OpenAPI sketch

```yaml
/v1/resources/ids:
  get:
    tags: [Resource]
    summary: List every resource id for the tenant, for sitemaps
    parameters:
      - { in: header, name: x-tenant-id, required: true, schema: { type: string, format: uuid } }
      - { in: header, name: x-internal-api-key, required: true, schema: { type: string } }
      - { in: query, name: cursor, required: false, schema: { type: string } }
      - { in: query, name: limit, required: false, schema: { type: integer, minimum: 1, maximum: 10000, default: 5000 } }
    responses:
      '200':
        content:
          application/json:
            schema: { $ref: '#/components/schemas/ResourceIdPageDto' }
      '400': { description: Missing or invalid x-tenant-id, cursor or limit }
      '401': { description: Missing or wrong internal key }
      '502': { description: MongoDB call failed }
      '503': { description: MongoDB call timed out }
components:
  schemas:
    ResourceIdPageDto:
      type: object
      required: [items, nextCursor]
      properties:
        items:
          type: array
          items: { $ref: '#/components/schemas/ResourceIdDto' }
        nextCursor:
          type: string
          nullable: true
          description: Pass as `cursor` for the next page; null on the last page.
    ResourceIdDto:
      type: object
      required: [id]
      properties:
        id:
          type: string
          description: Service-at-location id, as used in /search/<id> detail URLs.
        contentChangedAt:
          type: string
          format: date-time
          nullable: true
          description: When the record's content last changed (_sync.contentChangedAt); null when unknown.
```

## Open questions

1. The stray `tenantId_1` index on `resources` indexes a field the schema
   does not have; dropping it is a loader/DBA call.
2. Future agent runs should use the read-only `MONGODB_AGENT_RO_URI` user
   (mentioned in ISS-2514); these measurements used Norse-API's own
   `MONGODB_URI` with read-only operations.
