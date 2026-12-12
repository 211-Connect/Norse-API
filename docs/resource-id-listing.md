# Resource id listing (sitemap)

`GET /internal/resources/ids` lists every resource of one tenant, as
service-at-location ids with when each one's content last changed. It feeds
Norse's resource sitemap (ISS-2679): a Payload job in Norse pages through the
whole list on a schedule, caches it in Redis with a version key, and
`/sitemaps/resources-{n}.xml` is built only from that cache.

**It is never on Norse's request path.** Norse serves 50+ requests per second;
the sitemap routes read Redis only. This route is for the nightly job.

Decisions (Michał, 2026-12-09):

- `lastmod` comes from `_sync.contentChangedAt`, not `updatedAt` (an ISO
  string, missing on some tenants). The loader writes the field and the
  covering index on every tenant. Records still carrying the backfill time
  show that date as `lastmod`; no special handling.
- Shared records stay in each tenant's sitemap under that tenant's own URL;
  no cross-domain canonical.
- An id re-key (ISS-2514/2517) needs nothing here: old ids redirect, and the
  next job run lists the new ones.

## Contract

| | |
| --- | --- |
| Route | `GET /internal/resources/ids` (also `/v1/internal/resources/ids`) |
| Auth | `InternalApiGuard`: `x-internal-api-key` |
| Tenant | `x-tenant-id`, required, a UUID; `TenantMiddleware` answers `400` without it, before the guard and the query |
| Query | `cursor` (optional, opaque), `limit` (optional, 1–10,000, default 5,000) |
| `200` | `{ items: [{ id, contentChangedAt }], nextCursor }` |
| Errors | `400` bad tenant, cursor or limit; `401` bad internal key; `502` Mongo failed; `503` Mongo timed out |

- `id` is `serviceAtLocationId`, the id in `/[locale]/search/<id>`.
- `contentChangedAt` is `_sync.contentChangedAt` as ISO 8601 UTC, or `null`
  when the record lacks it. The sitemap omits `lastmod` for a `null` and
  still lists the record.
- Items come in ascending `id` order. Page with `nextCursor` until it is
  `null`; the last page never sends the caller to an empty one.
- The cursor is bound to the tenant that received it; replayed for another
  tenant it is a `400`.
- Shared records are included: the loader stores a copy under each tenant
  that receives a record, so `tenant_id` alone scopes the list.
- No `total`, no caching in Norse-API: the job is the only caller and caches
  the result itself.

It is published in the OpenAPI document under the tag
`Resource Ids (Internal)`, like the other routes Norse's jobs call with the
internal key (`internal/printable-directory-deliveries`,
`internal/crawler-traffic`), so Norse's generated SDK has it. It is not
reachable with a gateway API key.

## Query

```js
db.resources.find(
  { tenant_id: T, serviceAtLocationId: after ? { $gt: after } : { $type: 'string' } },
  { _id: 0, serviceAtLocationId: 1, '_sync.contentChangedAt': 1 },
).sort({ serviceAtLocationId: 1 }).limit(limit + 1)
 .hint({ tenant_id: 1, serviceAtLocationId: 1, '_sync.contentChangedAt': 1 })
 .readPref('secondaryPreferred').maxTimeMS(20000)
```

- **Index.** The hinted covering index lets Mongo answer from the index alone.
  The loader creates it; this repo does not declare it in the schema,
  although Mongoose `autoIndex` builds the schema's other indexes. A second
  definition under another name would make one of the two creations fail,
  and a deploy would build it on production during the day.
- **Until the index exists**, Mongo refuses the hint (`BadValue`, "hint
  provided does not correspond to an existing index") and the service retries
  with `{tenant_id: 1, serviceAtLocationId: 1}`. That is correct but reads
  each document; measured at ~19 s for WA211 and ~120 s for MBOA end to end.
  With the covering index, the same walk read no documents: about 16 ms of
  server time per 5,000 rows (measured 2026-12-07 as an ids-only covered
  walk).
- Keyset on `_id` is not an option: there is no `{tenant_id, _id}` index, and
  some tenants have ObjectId `_id`s that a string `$gt` skips.

## Files

- [resource-ids-internal.controller.ts](../src/resource/resource-ids-internal.controller.ts)
- [resource-ids.service.ts](../src/resource/resource-ids.service.ts)
- [resource-ids.cursor.ts](../src/resource/resource-ids.cursor.ts)
- DTOs: [resource-ids-query.dto.ts](../src/resource/dto/resource-ids-query.dto.ts),
  [resource-ids-response.dto.ts](../src/resource/dto/resource-ids-response.dto.ts)
