# Analytics event contract (`src/analytics/contract/`)

One contract for every analytics event payload. Norse-API (and Norse, for its cache-hit searches) produces the payloads; the writer (`src/analytics/v2/writer/`) reads them from the BullMQ `analytics-events` queue. The contract is defined by `class-validator` / `class-transformer` DTO classes in Norse-API and checked with `class-validator`. Ticket: ISS-2912. Design: "Search analytics pipeline: architecture and event model" (claude.ai artifact).

M1 has two events: `search` and `resource_fetch`. Browser events (`resource_viewed`, clicks, `search_step`, `visit_link`) come in M2.

## Where the files live

| Path                                                        | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/analytics/contract/dto/analytics-event-payload.dto.ts` | `AnalyticsEventPayloadDto`: fields every event payload carries (`event`, `eventId`, `eventVersion`, `ts`, `tenantId`, `sessionId`, `surface`, `consumerId`). `sessionId` and `consumerId` are optional (`null` or left out); the rest are required. Every event class extends it.                                                                                                                                                                                              |
| `src/analytics/contract/dto/search-event.dto.ts`            | `search`: `SearchEventDto` (header and visitor fields both kinds share), `SearchResultsEventDto` (what the search asked for and returned: query, locale, place, results, the v2 fields; both kinds carry them), `SearchFromApiEventDto` (`servedFrom: "norse_api"`, a search Norse-API answered; adds `requestId`, `cacheHits`, `latencyMs`) and `SearchFromCacheEventDto` (`servedFrom: "norse_cache"`, one Norse answered from its Redis cache; adds `resultsFromSearchId`). |
| `src/analytics/contract/dto/search-parts.dto.ts`            | Nested DTOs: `CacheHitsDto`, `NeedStateDto`, `UrgencyStateDto`, `SearchRequestDto`, `SearchPlaceDto`, `UserPlaceDto`.                                                                                                                                                                                                                                                                                                                                                          |
| `src/analytics/contract/dto/resource-fetch-event.dto.ts`    | `ResourceFetchEventDto`: `requestId`, `searchId`, `rank`, `serviceAtLocationId`, `entry`, `outcome`.                                                                                                                                                                                                                                                                                                                                                                           |
| `src/analytics/contract/contract-class.ts`                  | `contractClassFor`: the class an unknown payload is checked against.                                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/analytics/contract/analytics-event.constants.ts`       | Allowed values and limits. Urgency codes come from `V2_URGENCY_CODES`.                                                                                                                                                                                                                                                                                                                                                                                                         |

## Validating a payload

A producer that builds one class validates that class directly. For a payload of unknown shape, `contractClassFor(payload)` (`src/analytics/contract/contract-class.ts`) picks the class by `event`, and for `search` by `servedFrom`; it returns `null` for an unknown event name or `servedFrom`. The ingest endpoint uses it (see below).

```ts
const event = plainToInstance(SearchFromApiEventDto, payload);
const errors = validateSync(event, {
  whitelist: true,
  forbidNonWhitelisted: true,
  forbidUnknownValues: true,
});
```

- Always pass these three options: they are what makes the objects closed (an unknown field fails).
- `plainToInstance` without implicit conversion: `"3"` stays a string and fails `@IsInt`.

## Rules the DTOs follow

- Closed objects: an unknown field fails (`forbidNonWhitelisted`), at the top and in nested DTOs. This is how a cache-hit search is kept from carrying `requestId`, `cacheHits` or `latencyMs`, which describe a Norse-API call it never made. `cacheHits` is closed too (`CacheHitsDto`: `classify`, `embedding`, `answer`); a new cache is a new optional field.
- Fields that may be `null` use `@IsOptional()`, so `null` and a missing key both pass. Producers still send `null` for a field that does not apply (`weakMatch: null` is "not measured", `request: null` and `urgency: null` on v1, `userPlace: null` in M1); the writer treats a missing key as `null`. Fields that are never `null` (ids, `event`, `surface`, `page`, `limit`, `needs`, `results`, ...) are required.
- Each event class pins `event` with `@Equals`. `eventVersion` is checked once, in `AnalyticsEventPayloadDto`, against `ANALYTICS_EVENT_VERSIONS` (today only 1). It is the version of the event's shape, not the API version (`apiVersion`).
- Closed values (`@IsIn`) where the value decides what is counted or comes from a fixed v2 contract: `event`, `surface`, `servedFrom`, `apiVersion`, `outcome`, the urgency codes and need/urgency `state` and `source` (kept equal to `src/v2/rules/types.ts`), `refinementType` and `botVerdict` (Norse's `x-refinement-type` and `x-bot-verdict`; a new value starts in Norse and is added to `REFINEMENT_TYPES` or `BOT_VERDICTS` in the same change, see docs/analytics-context-headers.md). Open strings where values change without a contract change: need codes, question types (they change with `V2_QUESTION_RULE_V1`), `engine`, `place.mode`.
- `ts` is checked with `@IsRFC3339()` (a full date-time with `Z` or an offset; a date alone fails) and `@IsISO8601({ strict: true, strictSeparator: true })` (no impossible dates such as 30 February, and a `T` between date and time: RFC 3339 also allows a space). `IsISO8601`'s options (`strict`, `strictSeparator`) cannot require a time or a zone on their own. Producers send UTC from `toISOString()`; the `timestamptz` column stores an offset correctly. `tenantId` is a UUID (`@IsUUID()`).
- Ids Norse-API or Norse make are UUIDv7 (`@IsUUID('7')`): `eventId`, `requestId`, `searchId`, `parentRequestId`, `resultsFromSearchId`. `eventId` and `ts` are the same on every retry: the database finds a repeat by the pair `(event_id, ts)` (a partitioned table's key must hold `ts`), so a repeat with another `ts` would be stored and counted twice. Norse-API uses the `requestId` (`uuidv7()` in `src/common/request-id`), a Norse cache hit its new `searchId`, so Norse must make that one with UUIDv7 too (ISS-2927; Norse's `crypto.randomUUID()` gives v4).
- No gateway key id: who called is `consumerId`; per-key questions go to the gateway logs.
- Ids from elsewhere are opaque strings of 1-128 characters (`@IsString()`, `@Length`): `sessionId` (Norse's `session-id` cookie, 32 hex characters when Norse made it, but a client's cookie is kept as is), `consumerId` (gateway header `x-connect211-consumer`), `serviceAtLocationId`.
- Places use built-in validators, no regex: `zip` and `countyFips` are 5 digits (`@IsNumberString({ no_symbols: true })`, `@Length(5, 5)`), `state` 2 upper-case letters (`@IsAlpha()`, `@IsUppercase()`, `@Length(2, 2)`).
- Every field has `@ApiProperty` / `@ApiPropertyOptional`, as for HTTP DTOs.

## Tests

```bash
npx jest src/analytics/contract
```

`src/analytics/contract/testing/contract-fixtures.ts` holds the design's example payloads (`FIXTURES`, completed with the fields the design's shortened examples leave out); `contract.spec.ts` checks that every one passes, and checks a set of invalid payloads.

## Producers in Norse-API

The `search` event (`SearchFromApiEventDto`) is written by `GET /search` (v1) and `GET /v2/search` through `SearchEventService` (`src/analytics/v2/events/`), in the controllers and not in the search service, so printable directories are not counted. Only a search that answered gives an event; a failed one gives none. A call from `norse-web` without `x-surface` gives none either: Norse sends `x-surface` on every visitor's request, so such a call is one of Norse's own jobs (landing page warm-up, hybrid config cache), not a person searching. `eventId`, `requestId` and `searchId` are all `req.id`.

- After the response has been sent, or the client has gone away (also when the connection dropped before the search answered: every search still gives one event), the service fills in `place` and checks the event against the contract. It logs the event on one line at debug level (`[analytics-event] {...}`), plus a warning with the failing fields when it breaks the contract, and puts it on the queue (see [The queue](#the-queue-analytics-events)). Nothing here can fail or slow the request.
- `place` and `userPlace` come from `SearchPlaceService` (same folder). `place` comes from the request's location parameters only. With `coords`: `mode: "radius"`, `distance`, the point rounded to 2 decimals (about 1 km) as `cell`, and `zip`, `city`, `county`, `countyFips` and `state` from reverse geocoding that rounded point with OpenCage (cached in Redis; on an error or after 2 s they stay `null`). `countyFips` is OpenCage's `annotations.FIPS.county`; OpenCage has none for some places, such as San Francisco (a city that is also a county), and gives no `county` name there either, so both stay `null`. With `region` (an area search): `mode: "region"`, `cell` `null`, and the fields of that one Region, never geocoded. The id gives `zip` (`zip:98101`), `countyFips` (`county:53033`) and `state` (`state:WA`, or the first two digits of a county FIPS or place GEOID). The Region store (`RegionService.getSummaries`, cut at 2 s like geocoding) adds the county name for `county:` (`King County`, without the store's `, WA`), the city name for `place:` and the state of a `zip:`; on an error or a timeout only the fields from the id stay. A `zip:` or `place:` gets no county: either can span counties. With several Region ids (only API callers send them; Norse sends one), `mode: "region"` only. Neither: `null`.
- `userPlace`: where the visitor is, from `x-user-coords` (the browser location the visitor shared, sent by Norse, rounded to about 1 km): reverse-geocoded like `place`, giving only `zip`, `city`, `county`, `countyFips` and `state`, never the point; `null` without the header or when nothing is found.
- `filters` (v1): the result-panel filters, the `filters[key]=value` query parameters (facets), as `key:value`, one entry per value, trimmed, sorted and without repeats, e.g. `["languages:English", "languages:Spanish"]`. The key is the facet name as the request gives it, without the `facets.` field prefix the search adds; split an entry on its first `:` (a value may hold one). Empty when the search had none. An empty key or value is skipped (the search still applies a value as given, untrimmed); an entry is cut to 200 characters and the list to 50, so a caller's long value never fails the event. `taxonomy` (the codes the AI classifier predicted for a text query, scoping a hybrid search; a category search sends its code in `query`), `organization_id` (a search mode), `sort` and the place parameters are not filters. v2 sends `null` for now (ISS-3166).
- `null` for now: `widgetId`, `cacheHits` (the cache flags live only on trace spans).

The `resource_fetch` event (`ResourceFetchEventDto`) is written by `GET /resource/:id` through `ResourceFetchEventService` (same folder), from the controller once the lookup has settled. `GET /resource/original/:id` and the batch and titles routes give none.

- `outcome`: `found` for a 200, `not_found` for a 404 (including a moved listing that answers with a redirect). Any other failure (a 400, e.g. no translation for the locale, or a 5xx) gives no event, like a failed search, so `error` is not produced for now. The outcome is the lookup's, not the final HTTP status: a later failure (e.g. in an interceptor) does not change it.
- `serviceAtLocationId` is the id from the path, as asked for. An id longer than `ID_MAX_LENGTH` (anything typed into the path) gives no event; a legacy Mongo `_id` link still gives one.
- `searchId` and `rank` come from `x-search-id` and `x-rank` (`req.analyticsContext`, read from any caller). A deep link has neither: both `null`. A `rank` without a valid `searchId` is dropped (`null`): a position means nothing without its search.
- `entry` comes from `x-entry` (ISS-3069), read only from `norse-web` like the other Norse headers: `search_card`, `topic_card` or `deep_link` (`RESOURCE_ENTRIES`). Norse sends it on every resource page view; it is `null` for a partner (`surface: api`), for a Norse call that is not a page view (printing, a router prefetch) and for a value outside the list. Stored as sent: no rule ties it to `searchId`.
- `eventId` and `requestId` are `req.id`. Norse's own jobs give no event, and the event is logged and queued after the response, as for `search`.

## Events from Norse: `POST /analytics/v2/events`

Norse posts the events Norse-API cannot see itself (ISS-2926): in M1 the cache-hit `search` (built in Norse by ISS-2927, ISS-3068); in M2 browser events. Code: `src/analytics/v2/ingest/`. Not in the OpenAPI document (`@ApiExcludeController`): Norse keeps its own types.

```json
POST /analytics/v2/events
x-tenant-id: <tenant uuid>

{ "events": [ { "event": "search", "servedFrom": "norse_cache", ... } ] }
```

- Caller: only the gateway consumer `norse-web` (`NorseWebGuard`, reading `x-connect211-consumer` like docs/analytics-context-headers.md); anyone else gets `403`. The check relies on every request reaching the pod through Envoy, which sets `x-connect211-consumer` and drops a client-sent one; nothing reaches the pod around it. Locally, `ANALYTICS_TRUST_CONTEXT_HEADERS=true` with `NODE_ENV=development` lets any caller in, and `NorseWebGuard` logs a warning at start.
- Tenant: `x-tenant-id` is required (`TenantMiddleware`, `400` without it). The route is `@NotTenantScoped()` at the gateway (Norse's key spans tenants); instead every event's `tenantId` must equal `x-tenant-id` (case ignored), else `403` for the whole batch. The tenant is checked before the contract: a batch with an event for another tenant gets `403` even if other events would give `400`. An event's `tenantId` that passed is logged as the `x-tenant-id` value, like the events Norse-API makes itself; a missing or non-string one is a contract error (`400`).
- Batch: 1-50 events (`IngestEventsDto`), each an object; Express's default 100 kB body limit applies.
- Accepted events: only `search` with `servedFrom: "norse_cache"` in M1, in the shape of `SearchCacheHitInputDto` (below), not the stored `SearchFromCacheEventDto`. Other known events (`search` from `norse_api`, `resource_fetch`) are produced by Norse-API itself and are refused like an unknown name.
- Limits on the fields Norse fills from its context (all `search` events): `websiteId` a UUID, `utmSource` 1-100 characters, `referrerHost` 1-253, `widgetId` 1-128. A cache-hit `search` has `surface` `website` or `widget`, never `api`.
- Server-owned fields: `ts` (when the event reached Norse-API) and `consumerId` (from the gateway) are set by Norse-API; values in the body are replaced. Everything else (`sessionId`, `surface`, `utmSource`, ...) is taken from the event: one batch can mix sessions, and `norse-web` is trusted.
- All or nothing: one event that breaks its input class gives `400` with one `events[i].field: message` per violation, and nothing is recorded. Norse is our code, so a bad event is a bug to see at once.
- Success: `202` with no body. After the response each event is turned into its stored shape (below), then logged and queued like the other producers' events. The `202` waits neither for geocoding nor for Redis: an event that cannot be queued is dropped and counted, as for the others.

### The cache-hit `search`: what Norse sends, what is stored

A `norse_cache` row carries the same search fields as the `norse_api` row of the search it came from, so reports read one table without joining on `resultsFromSearchId` (ISS-3068). Two shapes:

- **Input** (`SearchCacheHitInputDto`, `src/analytics/v2/ingest/dto/`): the stored row (`SearchFromCacheEventDto`, `OmitType` of it) without `place` and `userPlace`, plus the raw place input Norse sent to `GET /search` for these results: `coordinates` (`[longitude, latitude]`), `region` and `distance` (miles), and `userCoordinates` (`[longitude, latitude]` of the visitor, from the `user-coords` cookie that `x-user-coords` is made of; left out or `null` when the visitor shared no location; a value that is not two numbers fails the contract). Norse fills every other field itself, by the same rules as a `norse_api` row: `locale` reduced (`es-MX` → `es`), `engine` (`hybrid` for `queryType: "hybrid"`, else `classic`), a blank `query` `null`, and on v1 `modelVersion`, `rulesVersion`, `limitedLocale`, `request`, `urgency`, `weakMatch` `null`, `needs` and `questions` empty, `filters` `null`.
- **Stored** (`SearchFromCacheEventDto`): the input as Norse sent it, with `place` and `userPlace` added after the response by `AnalyticsIngestService`. `userPlace` comes from `userCoordinates`, rounded to 2 decimals as `x-user-coords` is, through the same `SearchPlaceService.userPlace()` as a `norse_api` search; `null` when it was left out, `null` or off the globe, or nothing was found. `userCoordinates` is never queued. Norse never gets the resolved place back, so it comes from the raw input through the same `SearchPlaceService.place()` as a `norse_api` search, and both rows get the same `mode`, `distance`, `cell`, `zip`, `city`, `county` and `state`; `distance` left out is `0`, as `GET /search` reads it. The raw `coordinates`, `region` and `distance` are dropped and never queued; a failed lookup stores the event with `place: null`. Geocoding is cut at 2 s on each path, so `zip`, `city`, `county` and `state` can still be `null` on one row and set on the other. `requestId`, `cacheHits` and `latencyMs` are about a Norse-API call and are refused.
- `apiVersion` says which API version produced the results, not that a call was made. The v2 fields (needs, urgency, questions, weakMatch, versions) are accepted already; Norse sends them from the cached v2 response once it calls `GET /v2/search`.
- The `search_from_cache` CHECK in `analytics.search_events` requires `api_version`, `locale`, `questions`, `result_count` and `results` on a `norse_cache` row, as on a `norse_api` one except `request_id`.

```bash
npx jest src/analytics/v2/ingest
```

## The queue: `analytics-events`

`AnalyticsEventQueue` (`src/analytics/v2/queue/`, ISS-2920) puts every event the three producers make on the BullMQ queue `analytics-events` in `analytics-redis` (`ANALYTICS_REDIS_URL`, not the cache Redis). The writer (`src/analytics/v2/writer/`) reads it.

- The contract is checked at runtime only where events come from outside: the ingest endpoint answers 400 to a batch that breaks it. Server-built events are queued as built, without a check: their producers' tests check every event they build against its contract class, and the writer's integration test stores every fixture in `FIXTURES`, so a gap between the contract and the database schema shows in tests. If the database still refuses an event, the job with it fails without retries and stays in the failed list until it is put back (the writer README).
- Batches: one job per batch, name `events`, data `{ "events": [ ... ] }`. A batch is sent at 50 events or 1 s after its first event, whichever comes first, and on shutdown. One batch can mix event types, tenants and sessions.
- Job options: 60 attempts, with the writer's delay between them (1 s doubling to 60 s, about an hour in all). Retries are safe because the writer inserts with `ON CONFLICT DO NOTHING` on the primary key `(event_id, ts)` and the daily aggregates count only rows really inserted. A job keeps its events as they are, so a retry repeats the same `eventId` and `ts`. A finished job is removed; a failed one stays in the failed list (the last 10 000).
- Never in the request's way: events are queued after the response, and `enqueue` only adds to an in-memory batch. The Redis client has no offline queue and a 1 s command timeout.
- A batch is dropped, never retried by Norse-API, when `ANALYTICS_REDIS_URL` is empty (a warning at start-up), when Redis is not connected (dropped at once, not waited for) or when Redis refuses the job. Counted in `norse_analytics_events_total{outcome="dropped"}`; queued events count as `outcome="queued"`.
- Kill switch: `ANALYTICS_V2_ENABLED`, on by default; `false` turns it off. Off: no Redis client, nothing queued or counted. Events are still logged at debug level either way.

See the jobs on the local Redis from `compose.yaml` (`docker compose up -d`) (`ANALYTICS_V2_IT=true` also runs the queue's integration test against it). The compose file also runs the writer, which takes the jobs at once: stop it to see them waiting, and for the queue's integration test, which reads the waiting jobs.

```bash
docker compose stop analytics-writer
docker compose exec analytics-redis valkey-cli LLEN bull:analytics-events:wait
ANALYTICS_V2_IT=true npx jest src/analytics/v2
```

## Writer

The writer (`src/analytics/v2/writer/`, ISS-2923) does not check events against these DTOs: the ingest endpoint checks Norse's events, producers' tests check the server-built ones, and the database's types, NOT NULL and CHECK constraints refuse what still breaks the contract. The writer picks each event's table by `event`, ignores unknown fields, and fails a job with an event the database refuses, without retries. Its tests use `FIXTURES` from `src/analytics/contract/testing/contract-fixtures.ts`. See [src/analytics/v2/writer/README.md](../src/analytics/v2/writer/README.md).

## Norse

Norse (a separate repo) sends the cache-hit `search` event and, in M2, browser events, to `POST /analytics/v2/events`. It keeps its own TypeScript types. A change starts here.

## Add an event or change one

1. A new event: a `<event>-event.dto.ts` class extending `AnalyticsEventPayloadDto`, with `event` pinned by `@Equals`. Add its name to `ANALYTICS_EVENT_NAMES`.
2. Add a payload for each shape of the event to `FIXTURES` in `src/analytics/contract/testing/contract-fixtures.ts`.
3. `npx jest src/analytics/contract`; a new field or event needs its column or table in `analytics-db/migrations` and its mapping in the writer's `rows.ts` (`npx jest src/analytics/v2/writer` checks every column is filled); update Norse.

Changes that old events still pass (a new optional field, a new event, a new value in a closed list) keep `eventVersion`; deploy the writer before the producer starts sending them. A change that old events would fail (a renamed or removed field, a new required field, a narrower type) raises `eventVersion` (add the new number to `ANALYTICS_EVENT_VERSIONS`): keep the old version's class, pick the class by `eventVersion`, deploy the writer before the producer, and drop the old class once no queued or stored event uses it.
