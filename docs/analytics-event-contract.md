# Analytics event contract (`src/analytics/contract/`)

One contract for every analytics event payload. Norse-API (and Norse, for its cache-hit searches) produces the payloads; the Python writer reads them from the BullMQ `analytics-events` queue. The contract is defined by `class-validator` / `class-transformer` DTO classes in Norse-API and checked with `class-validator`. Ticket: ISS-2912. Design: "Search analytics pipeline: architecture and event model" (claude.ai artifact).

M1 has two events: `search` and `resource_fetch`. Browser events (`resource_viewed`, clicks, `search_step`, `visit_link`) come in M2.

## Where the files live

| Path | What |
| --- | --- |
| `src/analytics/contract/dto/analytics-event-payload.dto.ts` | `AnalyticsEventPayloadDto`: fields every event payload carries (`event`, `eventId`, `eventVersion`, `ts`, `tenantId`, `sessionId`, `surface`, `consumerId`). `sessionId` and `consumerId` are optional (`null` or left out); the rest are required. Every event class extends it. |
| `src/analytics/contract/dto/search-event.dto.ts` | `search`: `SearchEventDto` (the fields both kinds share) with `SearchFromApiEventDto` (`servedFrom: "norse_api"`, a search Norse-API answered) and `SearchFromCacheEventDto` (`servedFrom: "norse_cache"`, one Norse answered from its Redis cache, with `resultsFromSearchId` and no copied query, locale, needs or results). |
| `src/analytics/contract/dto/search-parts.dto.ts` | Nested DTOs: `CacheHitsDto`, `NeedStateDto`, `UrgencyStateDto`, `SearchRequestDto`, `SearchPlaceDto`, `UserPlaceDto`. |
| `src/analytics/contract/dto/resource-fetch-event.dto.ts` | `ResourceFetchEventDto`: `requestId`, `searchId`, `rank`, `serviceAtLocationId`, `outcome`. |
| `src/analytics/contract/analytics-event.constants.ts` | Allowed values and limits. Urgency codes come from `V2_URGENCY_CODES`. |

## Validating a payload

There is no shared helper yet: the producer knows which class it builds, so it validates that class directly. A helper that picks the class from an unknown payload (by `event`, and for `search` by `servedFrom`) comes with the ingest endpoint (T15), which is the first place that needs it.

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

- Closed objects: an unknown field fails (`forbidNonWhitelisted`), at the top and in nested DTOs. This is how a cache-hit search is kept from carrying a query or results. `cacheHits` is closed too (`CacheHitsDto`: `classify`, `embedding`, `answer`); a new cache is a new optional field.
- Fields that may be `null` use `@IsOptional()`, so `null` and a missing key both pass. Producers still send `null` for a field that does not apply (`weakMatch: null` is "not measured", `request: null` and `urgency: null` on v1, `userPlace: null` in M1); the writer treats a missing key as `null`. Fields that are never `null` (ids, `event`, `surface`, `page`, `limit`, `needs`, `results`, ...) are required.
- Each event class pins `event` with `@Equals`. `eventVersion` is checked once, in `AnalyticsEventPayloadDto`, against `ANALYTICS_EVENT_VERSIONS` (today only 1). It is the version of the event's shape, not the API version (`apiVersion`).
- Closed values (`@IsIn`) where the value decides what is counted or comes from a fixed v2 contract: `event`, `surface`, `servedFrom`, `apiVersion`, `outcome`, the urgency codes and need/urgency `state` and `source` (kept equal to `src/v2/rules/types.ts`), `refinementType` and `botVerdict` (Norse's `x-refinement-type` and `x-bot-verdict`; a new value starts in Norse and is added to `REFINEMENT_TYPES` or `BOT_VERDICTS` in the same change, see docs/analytics-context-headers.md). Open strings where values change without a contract change: need codes, question types (they change with `V2_QUESTION_RULE_V1`), `engine`, `place.mode`.
- `ts` is checked with `@IsRFC3339()` (a full date-time with `Z` or an offset; a date alone fails) and `@IsISO8601({ strict: true, strictSeparator: true })` (no impossible dates such as 30 February, and a `T` between date and time: RFC 3339 also allows a space). `IsISO8601`'s options (`strict`, `strictSeparator`) cannot require a time or a zone on their own. Producers send UTC from `toISOString()`; the `timestamptz` column stores an offset correctly. `tenantId` is a UUID (`@IsUUID()`).
- Ids Norse-API or Norse make are UUIDv7 (`@IsUUID('7')`): `eventId`, `requestId`, `searchId`, `parentRequestId`, `resultsFromSearchId`. `eventId` is the same on every retry: Norse-API uses the `requestId` (`uuidv7()` in `src/common/request-id`), a Norse cache hit its new `searchId`, so Norse must make that one with UUIDv7 too (ISS-2927; Norse's `crypto.randomUUID()` gives v4).
- No gateway key id: who called is `consumerId`; per-key questions go to the gateway logs.
- Ids from elsewhere are opaque strings of 1-128 characters (`@IsString()`, `@Length`): `sessionId` (Norse's `session-id` cookie, 32 hex characters when Norse made it, but a client's cookie is kept as is), `consumerId` (gateway header `x-connect211-consumer`), `serviceAtLocationId`.
- Places use built-in validators, no regex: `zip` and `countyFips` are 5 digits (`@IsNumberString({ no_symbols: true })`, `@Length(5, 5)`), `state` 2 upper-case letters (`@IsAlpha()`, `@IsUppercase()`, `@Length(2, 2)`).
- Every field has `@ApiProperty` / `@ApiPropertyOptional`, as for HTTP DTOs.

## Tests

```bash
npx jest src/analytics/contract
```

`src/analytics/contract/contract.spec.ts` holds the design's example payloads (`FIXTURES`, completed with the fields the design's shortened examples leave out), checks that every one passes, and checks a set of invalid payloads.

## Producers in Norse-API

The `search` event (`SearchFromApiEventDto`) is written by `GET /search` (v1) and `GET /v2/search` through `SearchEventService` (`src/analytics/v2/events/`), in the controllers and not in the search service, so printable directories are not counted. Only a search that answered gives an event; a failed one gives none. A call from `norse-web` without `x-surface` gives none either: Norse sends `x-surface` on every visitor's request, so such a call is one of Norse's own jobs (landing page warm-up, hybrid config cache), not a person searching. `eventId`, `requestId` and `searchId` are all `req.id`.

- After the response has been sent, or the client has gone away (also when the connection dropped before the search answered: every search still gives one event), the service fills in `place` and checks the event against the contract. Until the queue (ISS-2920) exists, it logs the event on one line at debug level (`[analytics-event] {...}`), plus a warning with the failing fields when it breaks the contract. Nothing here can fail or slow the request.
- `place` and `userPlace` come from `SearchPlaceService` (same folder). `place` comes from the request's location parameters only. With `coords`: `mode: "radius"`, `distance`, the point rounded to 2 decimals (about 1 km) as `cell`, and `zip`, `city`, `county` and `state` from reverse geocoding that rounded point with OpenCage (cached in Redis; on an error or after 2 s they stay `null`). With `region`: `mode: "region"` only, for now. Neither: `null`.
- `userPlace`: where the visitor is, from `x-user-coords` (the browser location the visitor shared, sent by Norse, rounded to about 1 km): reverse-geocoded like `place`, giving only `zip`, `city`, `county` and `state`, never the point; `null` without the header or when nothing is found.
- `null` for now: `widgetId`, `filters`, `cacheHits` (the cache flags live only on trace spans).

## Python writer

The writer (ISS-2923) has no copy of these DTOs. It validates with its own model; how it gets example payloads is not decided yet. It should check the `AnalyticsEventPayloadDto` fields and `event` first (an unknown event name or a broken payload goes to `analytics-events-dead`), then the event's own fields. A change here needs the matching change in the writer.

## Norse

Norse (a separate repo) sends the cache-hit `search` event and, in M2, browser events. It keeps its own TypeScript types. A change starts here.

## Add an event or change one

1. A new event: a `<event>-event.dto.ts` class extending `AnalyticsEventPayloadDto`, with `event` pinned by `@Equals`. Add its name to `ANALYTICS_EVENT_NAMES`.
2. Add a payload for each shape of the event to `FIXTURES` in `contract.spec.ts`.
3. `npx jest src/analytics/contract`; update the Python writer and Norse.

Changes that old events still pass (a new optional field, a new event, a new value in a closed list) keep `eventVersion`; deploy the writer before the producer starts sending them. A change that old events would fail (a renamed or removed field, a new required field, a narrower type) raises `eventVersion` (add the new number to `ANALYTICS_EVENT_VERSIONS`): keep the old version's class, pick the class by `eventVersion`, deploy the writer before the producer, and drop the old class once no queued or stored event uses it.
