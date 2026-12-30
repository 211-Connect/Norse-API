# Analytics context headers (`src/analytics/v2/context/`)

Norse-API writes the `search` and `resource_fetch` analytics events (P025 Analytics V2). Some of their fields come from request headers: who called (from the gateway), what only Norse knows about the visit, and which search a navigation came from. `AnalyticsContextMiddleware` reads them once per request into `req.analyticsContext` (ISS-2921). The event builders (ISS-2924, ISS-2925) take the fields from there.

Norse's side: Norse `docs/analytics-context-headers.md` (ISS-2922) and `docs/nav-from.md` (ISS-2918).

## Who is trusted

The Envoy gateway removes any `x-connect211-*` header the caller sent, then sets `x-connect211-consumer` from the API key's metadata. Nothing reaches Norse-API without passing Envoy. Norse's key has the consumer `norse-web`.

| Header                  | Read from        | Event field                                          |
| ----------------------- | ---------------- | ---------------------------------------------------- |
| `x-connect211-consumer` | the gateway      | `consumerId`                                         |
| `x-session-id`          | `norse-web` only | `sessionId`                                          |
| `x-surface`             | `norse-web` only | `surface`                                            |
| `x-widget-id`           | `norse-web` only | `widgetId` on `search`, when the surface is `widget` |
| `x-website-id`          | `norse-web` only | `websiteId`                                          |
| `x-utm-source`          | `norse-web` only | `utmSource`                                          |
| `x-referrer-host`       | `norse-web` only | `referrerHost`                                       |
| `x-bot-verdict`         | `norse-web` only | `botVerdict`                                         |
| `x-user-coords`         | `norse-web` only | `userPlace` on `search`                              |
| `x-entry`               | `norse-web` only | `entry` on `resource_fetch`                          |
| `x-search-id`           | any caller       | `searchId` on `resource_fetch`                       |
| `x-rank`                | any caller       | `rank` (null without a search)                       |
| `x-parent-request-id`   | any caller       | `parentRequestId` on `search`                        |
| `x-refinement-type`     | any caller       | `refinementType`                                     |

- `norse-web` (exact match): Norse's headers are read; `surface` is `website` or `widget` (`website` when missing or unknown).
- Any other caller, or no consumer: Norse's headers are ignored and `surface` is `api`. A partner sending the same headers is still recorded as `api` under its own consumer.
- The navigation headers are read from everyone: partner apps send `x-search-id` on `GET /resource/:id` themselves. Only they are in the OpenAPI document (`ApiSearchNavigationHeaders`, `ApiResourceNavigationHeaders`); Norse's own headers are not public API.
- No gateway key id: who called is `consumerId` (event contract).

## Checks

A header that fails its check is stored as `null` and logged at debug level. The request is never rejected. Missing or blank means missing, not invalid.

| Header                                  | Check                                                                                                                                                                                                      |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `x-connect211-consumer`, `x-session-id` | 1-128 characters                                                                                                                                                                                           |
| `x-surface`                             | `website` or `widget`                                                                                                                                                                                      |
| `x-widget-id`                           | percent-encoded by Norse like `x-utm-source`; decoded, trimmed, 1-128 characters, no NUL                                                                                                                   |
| `x-website-id`                          | a UUID (the tenant's Umami website), lower-cased                                                                                                                                                           |
| `x-utm-source`                          | always percent-encoded by Norse: `decodeURIComponent`, then trimmed, 1-100 characters; a value that fails to decode or holds NUL (`%00`, refused by Postgres) is `null`; other control characters are kept |
| `x-referrer-host`                       | a lower-cased hostname (letters, digits, `-`, `_`), no scheme, path or port, no IPv4 or IPv6 address, at most 253 characters                                                                               |
| `x-bot-verdict`                         | `BOT_VERDICTS`: `allow`, `bot`, `challenge`, `error`                                                                                                                                                       |
| `x-user-coords`                         | `longitude,latitude` as plain decimals in range, rounded to 2 decimals (about 1 km); only reverse-geocoded to zip, city, county and state, never stored                                                    |
| `x-search-id`, `x-parent-request-id`    | a UUIDv7, lower-cased (the event contract requires v7; Norse-API issues only v7)                                                                                                                           |
| `x-rank`                                | an integer from 1 to 2147483647 (Postgres `int4`)                                                                                                                                                          |
| `x-entry`                               | `RESOURCE_ENTRIES`: `search_card`, `topic_card`, `deep_link`                                                                                                                                               |
| `x-refinement-type`                     | `REFINEMENT_TYPES`: `next_page`, `refine`, `widened_distance`, `answered_questions`, `filter_changed`, `sort_changed`, `age_changed`, `narrowed_distance`, `area_changed`                                  |

The two lists live in the event contract (`src/analytics/contract/analytics-event.constants.ts`), which checks the same values (`@IsIn`). The database checks them too. A new verdict or refinement type goes to the database first (a migration), then to the list there, then to Norse: a value the list does not know is stored as `null`, one the database does not know fails the writer's whole batch.

## Routes

Every route of the controllers in `ANALYTICS_CONTEXT_CONTROLLERS` (`analytics-context.routes.ts`: `SearchController`, `V2SearchController`, `ResourceController`), applied in `AppModule.configure`; the events use it on `GET /search` (v1, v2) and `GET /resource/:id` (ISS-2925; `original/:id` gets the context but gives no event). Other controllers have no `req.analyticsContext`, except `POST /analytics/v2/events` (ISS-2926): its `NorseWebGuard` reads the same context, refuses (`403`) any caller that is not trusted, and sets `req.analyticsContext`. See docs/analytics-event-contract.md.

## Without the gateway (development)

Locally there is no Envoy, so no call is `norse-web`. `ANALYTICS_TRUST_CONTEXT_HEADERS=true` reads Norse's headers from any caller and lets any caller post to `POST /analytics/v2/events`; the app logs a warning at start (`AnalyticsContextMiddleware`, and `NorseWebGuard` for the endpoint). It works only with `NODE_ENV=development`: deployed images run with `NODE_ENV=production`, where the switch is ignored with a warning, since it would let any caller set `sessionId` and `surface`.

## Tests

```bash
npx jest src/analytics/v2/context
```

`analytics-context.routes.spec.ts` starts the real controllers with URI versioning and checks that every search and resource route gets `req.analyticsContext`.
