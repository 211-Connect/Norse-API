# Analytics event contract (`src/analytics/contract/`)

One contract for every analytics event payload. Norse-API (and Norse, for its cache-hit searches) produces the payloads; the writer (`src/analytics/v2/writer/`) reads them from the BullMQ `analytics-events` queue. The contract is defined by `class-validator` / `class-transformer` DTO classes in Norse-API and checked with `class-validator`. Ticket: ISS-2912. Design: "Search analytics pipeline: architecture and event model" (claude.ai artifact).

M1 has two events made on the server: `search` and `resource_fetch`. M2 adds the browser events (ISS-3171), which Norse sends from the page: `resource_viewed` and the listing clicks, the page's own clicks, `search_step` and `visit_link` (see [Browser events](#browser-events)).

## Where the files live

| Path                                                           | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/analytics/contract/dto/analytics-event-payload.dto.ts`    | `AnalyticsEventPayloadDto`: fields every event payload carries (`event`, `eventId`, `eventVersion`, `ts`, `tenantId`, `sessionId`, `surface`, `consumerId`). `sessionId` and `consumerId` are optional (`null` or left out); the rest are required. Every event class extends it.                                                                                                                                                                                              |
| `src/analytics/contract/dto/search-event.dto.ts`               | `search`: `SearchEventDto` (header and visitor fields both kinds share), `SearchResultsEventDto` (what the search asked for and returned: query, locale, place, results, the v2 fields; both kinds carry them), `SearchFromApiEventDto` (`servedFrom: "norse_api"`, a search Norse-API answered; adds `requestId`, `cacheHits`, `latencyMs`) and `SearchFromCacheEventDto` (`servedFrom: "norse_cache"`, one Norse answered from its Redis cache; adds `resultsFromSearchId`). |
| `src/analytics/contract/dto/search-parts.dto.ts`               | Nested DTOs: `CacheHitsDto`, `NeedStateDto`, `UrgencyStateDto`, `SearchRequestDto`, `SearchPlaceDto`, `UserPlaceDto`.                                                                                                                                                                                                                                                                                                                                                          |
| `src/analytics/contract/dto/resource-fetch-event.dto.ts`       | `ResourceFetchEventDto`: `requestId`, `searchId`, `rank`, `serviceAtLocationId`, `entry`, `outcome`.                                                                                                                                                                                                                                                                                                                                                                           |
| `src/analytics/contract/contract-class.ts`                     | `contractClassFor`: the class an unknown payload is checked against.                                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/analytics/contract/dto/browser-event.dto.ts`              | `BrowserEventDto`: the header of every browser event (`sessionId` required, `surface` always `website`, `websiteId`, `locale`, `clientTs`); `BrowserEventWithPlaceDto` adds `userPlace` (every one but `visit_link`). Both extend `AnalyticsEventHeaderDto`, the payload header without `sessionId`.                                                                                                                                                                           |
| `src/analytics/contract/dto/resource-interaction-event.dto.ts` | `ResourceViewedEventDto` (`entry`), `ResourceClickEventDto` (`placement`), `FavoriteAddEventDto` (`placement`, `favoriteListId`): table `resource_interaction_events`.                                                                                                                                                                                                                                                                                                         |
| `src/analytics/contract/dto/ui-event.dto.ts`                   | `LanguageSwitchEventDto`, `PlainUiEventDto` (`safe_exit_click`, `sms_click`), `CalloutClickEventDto`, `TitledUiEventDto` (`alert_click`, `highlight_click`): table `ui_events`.                                                                                                                                                                                                                                                                                                |
| `src/analytics/contract/dto/search-step-event.dto.ts`          | One class per `step` of v1 AI Classification: table `search_step_events`.                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/analytics/contract/dto/visit-link-event.dto.ts`           | `VisitLinkEventDto`, the stored `visit_link` (`visitorHash`, `keyVersion`, `isNewVisitor`): table `visit_links`.                                                                                                                                                                                                                                                                                                                                                               |
| `src/analytics/contract/analytics-event.constants.ts`          | Allowed values and limits. Urgency codes come from `V2_URGENCY_CODES`.                                                                                                                                                                                                                                                                                                                                                                                                         |

## Validating a payload

A producer that builds one class validates that class directly. For a payload of unknown shape, `contractClassFor(payload)` (`src/analytics/contract/contract-class.ts`) picks the class by `event`, for `search` by `servedFrom` and for `search_step` by `step`; it returns `null` for an unknown event name, `servedFrom` or `step`. The ingest endpoint uses it (see below).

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
- Closed values (`@IsIn`) where the value decides what is counted or comes from a fixed contract: `event`, `sort`, `surface`, `servedFrom`, `apiVersion`, `outcome`, the urgency codes and need/urgency `state` and `source` (kept equal to `src/v2/rules/types.ts`), `refinementType` and `botVerdict` (Norse's `x-refinement-type` and `x-bot-verdict`; the database checks both lists, so a new value goes to the database first, then `REFINEMENT_TYPES` or `BOT_VERDICTS`, then Norse; see docs/analytics-context-headers.md). Open strings where values change without a contract change: need codes, question types (they change with `V2_QUESTION_RULE_V1`), `engine`, `place.mode`.
- `ts` is checked with `@IsRFC3339()` (a full date-time with `Z` or an offset; a date alone fails) and `@IsISO8601({ strict: true, strictSeparator: true })` (no impossible dates such as 30 February, and a `T` between date and time: RFC 3339 also allows a space). `IsISO8601`'s options (`strict`, `strictSeparator`) cannot require a time or a zone on their own. Producers send UTC from `toISOString()`; the `timestamptz` column stores an offset correctly. `tenantId` is a UUID (`@IsUUID()`).
- Ids Norse-API or Norse make are UUIDv7 (`@IsUUID('7')`): `eventId`, `requestId`, `searchId`, `parentRequestId`, `resultsFromSearchId`. `eventId` and `ts` are the same on every retry: the database finds a repeat by the pair `(event_id, ts)` (a partitioned table's key must hold `ts`), so a repeat with another `ts` would be stored and counted twice. That holds for the queue's retries only: `ts` is set when an event reaches Norse-API, so a POST sent again to `POST /analytics/v2/events` would get a new `ts` and be stored twice. Hence nothing on the way from Norse or the browser to Norse-API retries: a failed post is a lost event, logged and counted, as when the queue drops one (decided for ISS-3172; if retries are ever needed, add a dedup on `eventId` in ingest, e.g. Redis `SET NX` with a TTL). Norse-API uses the `requestId` (`uuidv7()` in `src/common/request-id`), a Norse cache hit its new `searchId`, so Norse must make that one with UUIDv7 too (ISS-2927; Norse's `crypto.randomUUID()` gives v4).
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
- `sort` (v1): the order the search was asked for, `sort` of `GET /search`: `relevance` (also when the request had none), `distance`, `name` or `organization` (`SEARCH_SORTS`). Norse always sends one, the visitor's choice or its default (nearest first for most located searches), so `sort` alone does not say that the visitor chose it: `refinementType: "sort_changed"` does. v2 sends `null`.
- `refinementType`: what changed on the results page since `parentRequestId`: `filter_changed`, `sort_changed`, `age_changed`, `widened_distance`, `narrowed_distance` (also back to "Area only") or `area_changed` (another place), and `next_page` or `answered_questions`. `refine` is any other change: several at once, and the rows stored before ISS-3462. Norse's v2 pages name no parent search yet (ISS-3146); then they send the same types. The age itself is never stored: it is personal data.
- `widgetId`: the tenant's widget the search came from, from Norse's `x-widget-id` (ISS-3184); only when `surface` is `widget`, `null` when the id is missing or invalid.
- `null` for now: `cacheHits` (the cache flags live only on trace spans).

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
- Accepted events: `search` with `servedFrom: "norse_cache"`, in the shape of `SearchCacheHitInputDto` (below), not the stored `SearchFromCacheEventDto`; every browser event but `visit_link` in its stored shape with `userCoordinates` instead of `userPlace` (see [Browser events](#browser-events)); and `visit_link` in the shape of `VisitLinkInputDto`, with the raw `visitorId` (below). Other known events (`search` from `norse_api`, `resource_fetch`) are produced by Norse-API itself and are refused like an unknown name. One batch may mix kinds.
- Limits on the fields Norse fills from its context (all `search` events): `websiteId` a UUID, `utmSource` 1-100 characters, `referrerHost` 1-253, `widgetId` 1-128. A cache-hit `search` has `surface` `website` or `widget`, never `api`.
- Server-owned fields: `ts` (when the event reached Norse-API) and `consumerId` (from the gateway) are set by Norse-API; values in the body are replaced. Everything else (`sessionId`, `surface`, `utmSource`, ...) is taken from the event: one batch can mix sessions, and `norse-web` is trusted.
- Event by event: an event that breaks its input class is left out, the others are recorded. The `202` lists the left-out events' problems in `rejected` (one `events[i].field: message` per violation, never a value), and Norse-API logs them at `warn`. Only when no event of the batch keeps its contract is the answer `400` with that list, and nothing is recorded. Browser events come from pages, so one bad event (a CMS title too long, a browser with a broken clock) must not cost the other events of its batch.
- Success: `202` with `{ "rejected": [...] }` (empty when every event passed). After the response each event is turned into its stored shape (below), then logged and queued like the other producers' events. The `202` waits neither for geocoding nor for Redis: an event that cannot be queued is dropped and counted, as for the others.

### The cache-hit `search`: what Norse sends, what is stored

A `norse_cache` row carries the same search fields as the `norse_api` row of the search it came from, so reports read one table without joining on `resultsFromSearchId` (ISS-3068). Two shapes:

- **Input** (`SearchCacheHitInputDto`, `src/analytics/v2/ingest/dto/`): the stored row (`SearchFromCacheEventDto`, `OmitType` of it) without `place` and `userPlace`, plus the raw place input Norse sent to `GET /search` for these results: `coordinates` (`[longitude, latitude]`), `region` and `distance` (miles), and `userCoordinates` (`[longitude, latitude]` of the visitor, from the `user-coords` cookie that `x-user-coords` is made of; left out or `null` when the visitor shared no location; a value that is not two numbers fails the contract). Norse fills every other field itself, by the same rules as a `norse_api` row: `locale` reduced (`es-MX` → `es`), `engine` (`hybrid` for `queryType: "hybrid"`, else `classic`), a blank `query` `null`, and on v1 `modelVersion`, `rulesVersion`, `limitedLocale`, `request`, `urgency`, `weakMatch` `null`, `needs` and `questions` empty, `filters` `null`.
- **Stored** (`SearchFromCacheEventDto`): the input as Norse sent it, with `place` and `userPlace` added after the response by `AnalyticsIngestService`. `userPlace` comes from `userCoordinates`, rounded to 2 decimals as `x-user-coords` is, through the same `SearchPlaceService.userPlace()` as a `norse_api` search; `null` when it was left out, `null` or off the globe, or nothing was found. `userCoordinates` is never queued. Norse never gets the resolved place back, so it comes from the raw input through the same `SearchPlaceService.place()` as a `norse_api` search, and both rows get the same `mode`, `distance`, `cell`, `zip`, `city`, `county` and `state`; `distance` left out is `0`, as `GET /search` reads it. The raw `coordinates`, `region` and `distance` are dropped and never queued; a failed lookup stores the event with `place: null`. Geocoding is cut at 2 s on each path, so `zip`, `city`, `county` and `state` can still be `null` on one row and set on the other. `requestId`, `cacheHits` and `latencyMs` are about a Norse-API call and are refused.
- `apiVersion` says which API version produced the results, not that a call was made. The v2 fields (needs, urgency, questions, weakMatch, versions) are accepted already; Norse sends them from the cached v2 response once it calls `GET /v2/search`.
- The `search_from_cache` CHECK in `analytics.search_events` requires `api_version`, `locale`, `questions`, `result_count` and `results` on a `norse_cache` row, as on a `norse_api` one except `request_id`.

```bash
npx jest src/analytics/v2/ingest
```

## Browser events

What only the browser sees (ISS-3171). The page calls `trackEvent`; Norse's interactions route (`/api/analytics/interactions`, ISS-3172) sets `sessionId` from the cookie, `tenantId`, `websiteId` and `surface`, adds the visitor's `userCoordinates` from the `user-coords` cookie, and posts the batch to `POST /analytics/v2/events`. Norse-API sets `ts` and `consumerId`, as for every ingested event.

Every browser event carries, besides the payload header:

- `sessionId`: required. Norse's route drops a request without the session cookie, so a browser event always has one; the tables have `session_id NOT NULL`.
- `surface`: always `website`. Only Norse pages send browser events; the widget and API partners do not.
- `websiteId` (nullable), `locale` (the page language as Norse's `analyticsLocale()` gives it: lower case, the region dropped, a script kept: `es` for `es-MX`, `zh-hant` for `zh-Hant`; `destinationLanguage` takes the same form).
- `clientTs`: when it happened by the browser's clock. Only for ordering browser events within a session (one ingest batch shares one `ts`); never compared with a server event's `ts`, since the clocks differ. Counting and partitions use `ts`.
- `eventId`: a UUIDv7 the page makes (not `crypto.randomUUID()`, which gives v4). The browser path does not retry (see the `eventId` rule above).
- `userPlace` (all but `visit_link`): Norse sends `userCoordinates` (`[longitude, latitude]`, or `null` or left out without a shared location), never `userPlace`; Norse-API resolves it after the response with the same `SearchPlaceService.userPlace()` as a search, once per visitor point in a batch, and never queues the coordinates. A `userPlace` in the body leaves the event out (`userPlace: set by Norse-API from userCoordinates` in `rejected`). A failed lookup stores `userPlace: null`.

| Event                                                                                                              | Class                              | Own fields                                                                                                       | Table                         |
| ------------------------------------------------------------------------------------------------------------------ | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `resource_viewed`                                                                                                  | `ResourceViewedEventDto`           | `serviceAtLocationId`, `searchId`, `rank`, `entry` (`search_card`, `topic_card`, `shared`, `external`, `direct`) | `resource_interaction_events` |
| `phone_click`, `website_click`, `direction_click`, `email_click`, `website_button_click`, `resource_details_click` | `ResourceClickEventDto`            | `serviceAtLocationId`, `searchId`, `rank`, `placement` (`search_card`, `resource_page`)                          | `resource_interaction_events` |
| `favorite_add_to_list`                                                                                             | `FavoriteAddEventDto`              | as a click, plus `favoriteListId`                                                                                | `resource_interaction_events` |
| `language_switch`                                                                                                  | `LanguageSwitchEventDto`           | `searchId`, `destinationLanguage`                                                                                | `ui_events`                   |
| `safe_exit_click`, `sms_click`                                                                                     | `PlainUiEventDto`                  | `searchId`                                                                                                       | `ui_events`                   |
| `callout_click`                                                                                                    | `CalloutClickEventDto`             | `searchId`, `calloutType`                                                                                        | `ui_events`                   |
| `alert_click`, `highlight_click`                                                                                   | `TitledUiEventDto`                 | `searchId`, `title` (nullable, at most 200)                                                                      | `ui_events`                   |
| `search_step`                                                                                                      | by `step`, see below               |                                                                                                                  | `search_step_events`          |
| `visit_link`                                                                                                       | `VisitLinkEventDto` (stored shape) | `visitorHash`, `keyVersion`, `isNewVisitor`                                                                      | `visit_links`                 |

- Names follow Umami's events (`trackEvent` sends to both until the switch to v2); Umami's `resourceId` is `serviceAtLocationId`. `resourceTitle` is not sent: titles are looked up when read.
- `rank` needs its `searchId`. `entry` is on `resource_viewed` only and replaces `deep_link` with `shared`, `external` and `direct`; `resource_fetch` keeps `RESOURCE_ENTRIES`. A click has a `placement` instead.
- `sms_click` is the SMS share control (it shares the page by text message), not a listing's SMS contact, so it has no listing.
- Each class carries only its own fields: a `title` on `sms_click` or a `placement` on `resource_viewed` fails.

`search_step` records how a person went through v1 AI Classification in Norse's search dialog, only what never reaches the search API (the answers do, on the search that follows). The steps come before that search, which gets its `searchId` only when it runs, so every step carries a `flowId`: a UUIDv7 Norse makes when a query is sent in the dialog, the same on every step of that pass, and sent with the search the pass ends in (ISS-3176 adds it to the `search` event), so a step links to its search exactly, not by time. `searchId` is set only when the dialog opened over a results page (a link with `ai_options`). One class per `step`, each with only its fields:

| `step`                 | Class                          | Fields                                                                                                       |
| ---------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `options_shown`        | `OptionsShownStepEventDto`     | `scenario`, `optionCodes` (all offered, in order), `preselectedCodes`, `visibleOptions` (before "show more") |
| `confirmed`            | `ConfirmedStepEventDto`        | `scenario`, `toggles`, `secondsToAnswer`, `selectedCodes` (at least one)                                     |
| `skipped`, `dismissed` | `LeftOptionsStepEventDto`      | `scenario`, `toggles`, `secondsToAnswer`                                                                     |
| `query_edited`         | `QueryEditedStepEventDto`      | `scenario`                                                                                                   |
| `prediction_failed`    | `PredictionFailedStepEventDto` | `failureReason` (`timeout`, `error`)                                                                         |

`scenario` is `clarify_low_info` or `clarify_multiple_labels`; codes are need codes from `GET /search/predict`, at most 50 per list. v2 search steps (questions, emergency, hotline) come with ISS-3177.

`visit_link` (ISS-3178) links the sessions of one browser without storing an id that can be matched to it. The page keeps a `visitorId` (UUIDv7) in `localStorage` and sends it once per session with `isNewVisitor` (`VisitLinkInputDto`, `src/analytics/v2/ingest/dto/visit-link-input.dto.ts`). Ingest replaces it, before the event is logged or queued, with `visitorHash` = `HMAC-SHA256(key, 'visit_link:v1:' + lower-case visitorId)` in hex and the key's `keyVersion` (`VisitorHashService`); the raw id is in no log, job or row, and a contract error names the field, never the value. `userCoordinates`, which Norse adds to every browser event, is dropped: a visit link has no place.

- Key: `ANALYTICS_VISITOR_HMAC_KEY` = `<version>:<hex key>`, the key at least 32 bytes (`openssl rand -hex 32`), one per environment and known only to Norse-API, so neither the database nor a browser alone links a hash to a device. Without a valid key Norse-API starts, warns once, and skips every `visit_link` without a word (still `202`, nothing in `rejected`: it is off by configuration, not broken); other events go on.
- Rotation, every 12 months: replace the key and raise the version. Hashes of the old key can no longer be linked to anyone, in line with the ~13-month retention. A browser's hash changes with the key, so a report across a rotation counts it twice; `keyVersion` tells the two apart.
- Limits for reports: one browser, not one person; Safari clears `localStorage` after 7 days without a visit, so returning iPhone visitors are undercounted; private windows and cleared site data give a new `visitorId` (`isNewVisitor: true`).

The tables (`analytics-db/migrations/20261222120000_create_browser_event_tables.sql`) mirror the classes with CHECK constraints (an entry only on a view, a placement on every click, each step's fields only on that step) and appear in the `analytics.events` view under their event name. The view also has `client_ts` (browser events; `NULL` on server events) and `flow_id` (`search_step`; `NULL` elsewhere until ISS-3176 adds it to `search_events`). No daily aggregates yet: they come with the Analytics API (M3).

```bash
npx jest src/analytics/contract src/analytics/v2/ingest src/analytics/v2/writer
```

## The queue: `analytics-events`

`AnalyticsEventQueue` (`src/analytics/v2/queue/`, ISS-2920) puts every event the three producers make on the BullMQ queue `analytics-events` in `analytics-redis` (`ANALYTICS_REDIS_URL`, not the cache Redis). The writer (`src/analytics/v2/writer/`) reads it.

- The contract is checked at runtime only where events come from outside: the ingest endpoint leaves out the events that break it (`400` when none is left). Server-built events are queued as built, without a check: their producers' tests check every event they build against its contract class, and the writer's integration test stores every fixture in `FIXTURES`, so a gap between the contract and the database schema shows in tests. If the database still refuses an event, the job with it fails without retries and stays in the failed list until it is put back (the writer README).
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

Norse (a separate repo) sends the cache-hit `search` event and the browser events to `POST /analytics/v2/events`. It keeps its own TypeScript types. A change starts here.

## Add an event or change one

1. A new event: a `<event>-event.dto.ts` class extending `AnalyticsEventPayloadDto`, with `event` pinned by `@Equals`. Add its name to `ANALYTICS_EVENT_NAMES`.
2. Add a payload for each shape of the event to `FIXTURES` in `src/analytics/contract/testing/contract-fixtures.ts`.
3. `npx jest src/analytics/contract`; a new field or event needs its column or table in `analytics-db/migrations` and its mapping in the writer's `rows.ts` (`npx jest src/analytics/v2/writer` checks every column is filled); update Norse.

Changes that old events still pass (a new optional field, a new event, a new value in a closed list) keep `eventVersion`; deploy the writer before the producer starts sending them. A change that old events would fail (a renamed or removed field, a new required field, a narrower type) raises `eventVersion` (add the new number to `ANALYTICS_EVENT_VERSIONS`): keep the old version's class, pick the class by `eventVersion`, deploy the writer before the producer, and drop the old class once no queued or stored event uses it.
