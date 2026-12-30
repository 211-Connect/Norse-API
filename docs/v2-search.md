# v2 search (`GET /v2/search`)

Hybrid search plus classification and the clarification rules engine ([v2-rules-engine.md](v2-rules-engine.md)). Ticket: ISS-2499. **The request and response shapes are a draft until the v2 ADR (ISS-2493); the contract is [v2-answer-contract.md](v2-answer-contract.md).**

## Routing and flag

- `GET /v2/search` reaches `V2SearchController`; the path picks the version (ISS-2496). `x-api-version: 2` is a 400 on every path, so `/search` with that header no longer reaches v2. `GET /search` and `GET /v1/search` stay v1, unchanged.
- `POST /v2/search` takes the v1 POST body (`geometry`) and the same `Content-Type: application/json` check; the body goes to hybrid search unchanged.
- **Tenant and language come from the URL only (ADR 0039 Decision 34).** Every v2 search request (`GET` and `POST /v2/search`) needs `tenant_id` and `locale` in the query string. v2 does not read `x-tenant-id` or `accept-language`: on v2 requests `TenantMiddleware` and `LocaleMiddleware` copy the URL values over them. Why: a copied URL alone must reproduce the search, and the CDN keys by URL and ignores `Vary` (on 2026-11-17 a second tenant got another tenant's cached body). A missing or empty value is a `400` that names the param (`V2UrlMirrorsGuard`); an invalid `tenant_id` or a `locale` that is not an exact supported code is a `400` too. Example: `GET /v2/search?query=rent&tenant_id=<tenant uuid>&locale=en`. v1 `/search` does not need them.
- **Typed town (always on).** A place typed in the query (a city, a county, a ZIP of the tenant's states) sets the search Region and replaces `region`. The town adds no point, and the caller's `lat`/`lng` (or `coords`) are dropped, so a saved point cannot rank. A `distance` over the area limit (100 miles) is dropped. The answer lists the place in `location.typed` with `used: true`; a weak or ambiguous match is only offered and has `used: false`. A slice that matches a place's own name beats an alias match. A common word in the tenant's documents is no town. A town is applied only when the tenant has a service in it and its city share is sure; otherwise it is offered. An emergency query (popup band, a failed emergency check, or U-0) offers the town on the list and on pins. A county or ZIP named in full applies without the data checks. The street of a typed address (`400 Broad St` in `food 400 Broad St Seattle`) leaves the text the ranking reads, like the town, so it cannot match a service by its words; the search still covers the whole town. A street is the last number before the town and the words after it, when documents of all tenants use the last word mostly in addresses and no word mostly in text (`isStreet`); a failed count keeps the words and marks the answer degraded. An address typed alone lists the town, like the town typed alone. A text that names a city and a ZIP names two places, so the town is offered and the street stays. The danger check still reads the street. `town=off` does not search in the typed place. With and without it, the classifier reads the text without its confirmed places, so a place does not change the danger answer. Code: `src/v2/search/typed-town`.
- **Crisis pins.** A search with the emergency popup band, or `urgency=U-0`, pins up to 3 crisis lines (`crisis_pin: true` on the hit) and returns up to 7 more on page 1 as `crisis_more` (not pinned; also in `results` at their own rank). `crisis=no` (the person answered "not in a crisis") drops the pins and `crisis_more`; an explicit `urgency=U-0` still pins. An answer of `U-1` to `U-4` also drops them. The pins lead the first page in every list and every sort, also without a text; the asked sort orders the rows after them. A record that shares a phone number or a website (host and path) with a kept line leaves the pins and `crisis_more`; it stays in the normal results. Lines are graded by fused score times `crisis_p`; when no document passes the `crisis_p` filter (a tenant with no crisis labels), the taxonomy fallback pins instead. A document the `crisis_p` read did not return is dropped from the grade, never ranked as `crisis_p = 1`. ADR 0039 is the parent decision; there is no separate ADR in ArchitectureDocs yet. A crisis search with no place on it serves the tenant's state (Lucas 12-11): the pool is limited to the state outline. If that read fails, or leaves no line, the pool runs again without the outline and the answer is marked degraded. When the soft band's emergency question stands beside a list with no results (weak text, no `needs`), the list holds up to 3 crisis services and nothing else. With the lists Best and All the map pins hold the same.
- **Pins in the response.** `include_pins=true` on `GET` and `POST /v2/search` adds `pins`: `{ id, lat, lng, name, service_at_location_id, group_key?, needs }` for every located location of the kept set (at most 1,100 when fusion runs). Absent `pins` means "not sent" (pin read failed, or fusion did not run): the caller uses `/v2/search/pins`. `pins: []` means no pins. `/v2/search/pins` ignores the parameter. Decision: `docs/decisions/pins-in-v2-search-response.md`.
- **One switch.** `V2_SEARCH_ENABLED` must be exactly `true` (`TRUE` or `true ` is off). Anything else answers `404` before validation on `GET /v2/search`, `POST /v2/search` and `GET /v2/search/pins` (`V2SearchEnabledGuard`). The default is off. v1 does not read it.
- No tenant gate. With the switch on, v2 is served for every tenant the caller's key may read (gateway scope `norse-api.<tenant>.read`; as on v1, a gateway key needs `.write` for `POST`, and a request without the gateway identity headers has no tenant scope). Which search Norse's own pages use is Norse's choice: the Payload flag `enableV2Api` and the search engine option `v2`. Norse-API reads `enable_v2_api` only to pick where scorecard overrides are stored.
- **Failed tenant config read.** v2 answers page 1 `200` with default tenant settings and the `partial_results` notice (no `X-Degraded`); a later page is a `503` unless it asks an emergency question. Such an answer, `GET` search and pins, is `no-store`. A config this process still holds in memory is used as before. The default includes AI classification **on**: during a failed read, a tenant with `ai_classification: off` is classified as if it were on (Payload does not write that field yet).
- `NEED_BOOST_ENABLED`: the need boost (need list in rank fusion, summed-ranking fallback) is on by default (Lucas 2026-11-18). Unset means on; only `false` (any case, no spaces) turns it off; a value with spaces reads as the default (on). It needs the `sune_need_weights` rank_features mapping on the index.
- `V2_CLASSIFY_TIMEOUT_MS`: timeout of the classify call, integer ms, default 1000 (Lucas 2026-11-13: ml-broker is slow; was 300). A value outside 100 to 5000 is clamped to that range; a value that is not a positive integer uses the default.
- `EMBEDDING_CACHE_ENABLED`: the query embedding cache is on unless `false` (any case, no spaces). `EMBEDDING_CACHE_TTL_MS` sets its lifetime (positive integer ms, default 24 h).
- `EMBEDDING_LOCAL_BASE_URL`: our own embedding server, v2 only. Set: a v2 query embedding asks it and `EMBEDDING_BASE_URL` at once and uses the first good answer, stored under its own cache key (`query_embedding:race:`). Empty: `EMBEDDING_BASE_URL` only. v1 never calls it and never reads that key.
- Tenant setting `ai_classification` (in the `search_config:<tenant>` Redis value): only exactly `off` switches AI classification off for that tenant. A missing, null or unknown value means on (`tenantAiClassification`).
- **Eligibility scores and the graded demote.** ml-broker `search-classification` may answer `eligibility: { status, scores: [{ code, tier, score }] }` (codes from `src/search/internal/eligibility-tree.json`, a copy of dagster `lib/enrichments/eligibility-tree.json`; a score in 0-1). ml-broker returns the raw score of every query code (a zero too); Norse-API alone applies the cutoffs. The scores are raw head probabilities (a phrase or age rule hit scores 1.0). A code is named when its score is at or above the cutoff of its code, `CUTOFFS.eligibility.byCode[code]`, else `fallback` 0.5 (`src/v2/rules/config.ts`). The cutoffs are constants seeded from the round 3 per-code dev thresholds (`hq-head-v5t2`, precision 0.95, and 0.90 for `AGE-YOUTH`; E-VET P 0.86 R 0.70, AGE-OLDER P 0.84 R 0.81) (`HEAD_DEV_THRESHOLDS` in `src/v2/rules/eligibility-settings.ts`, fixed in code: no env). A missing, `error` or malformed field (a score entry with an unknown tier or a score outside 0-1) means "unknown": never an empty list, never a failure of the request. There is no tenant switch: the demote runs whenever a hit has an eligibility card (labelling a tenant's services is the opt-in). With an `ok` signal, services whose `elig_restrictions` items the query does not meet lose vote in the taxonomy and need lists (`src/search/internal/eligibility-demote.ts`): same code or a child = met; a Tier 2 card item with only its parent named costs `1 - PARENT_CREDIT` (0.7); with a sibling named, `1 - SIBLING_CREDIT` (0.35). Both are constants in `src/v2/rules/eligibility-settings.ts`, the same for every group (no env, no global setting). An age item (`AGE:14-24`, `AGE:62-`) holds the ages the service states. Each age code of the query means the range in the tree (`AGE-CHILD` 0-17, `AGE-YOUTH` 0-24, `AGE-OLDER` 50 and over), and the item is met when one of those ranges overlaps it. A query with no age code lowers only a children-only item (highest age `CHILD_ONLY_MAX`, 18, because school-age services state "ages 5-18") or an older-only item (`OLDER_MIN`, 50). An item `@q` suffix is ignored. A query that names the service by name keeps its vote. The `elig_*` fields never appear in a response. An `error`, malformed or failed eligibility answer marks the response degraded (not stored). The classify cache key version is `v4` and the key holds a hash of the eligibility cutoffs.

## Pipeline (`V2SearchService.search`)

1. Flag check (guard, above), then the query DTO (`V2SearchQueryDto`: the v1 search params without `query_type`, plus `needs`, `not_needed`, `unanswered`, `urgency`, `crisis`, `clarify`; `passed_needs` and `crisis=declined` are old names that `translateOldNames` rewrites). An unknown code in a need list, `N-X` in `needs`, or one code in two need lists gives `400`; the message names each code.
2. Classify: ml-broker `search-classification/predict`, once, only when `query` is a string with text after trim. A string array or an AND/OR object has no text for the model (`hasText` false). A failure or timeout never fails the request: signals become `status: 'error'` and `model_version` is `null`. No text: signals are `{ needs: { status: 'ok', scores: {} }, emergency: null }`.
3. `decide(...)` with an empty tenant context.
4. `boostNeeds` become `NeedScore[]` (tier from the SUNE code; score 1 for a caller need, else the classify score).
5. Area search (`region`, `area_match`, `unlocated`; PR #313): `resolveArea` (`src/search/internal/area/resolve-area.ts`, shared with v1 `SearchService`) checks each Region exists (unknown: `400`, before the search runs) and fills `area_match`/`unlocated` from the tenant search config. Then `HybridSearchService.searchHybrid` with `query_type: 'hybrid'`, `rankingVersion: 'v2'` and the `area`, if any.
6. `finalize(...)` with the hits total and the per-need counts (`by_code`). `by_code` is `null` (not counted) when `clarify=never`, no codes were asked, or the count failed; every option is then kept. With the switch on, the input also holds `match` (what the hits say about the query words) and `weak`; see `docs/v2-rules-engine.md`.
7. Response: the switch-day answer, built once by `toSwitchDayAnswer` (`src/v2/search/answer/`) from the internal answer: `total_items`, `results[]`, `intent`, `location`, `questions[]`, `phone_line`, `notices[]`, `need_names`, `crisis_more`, `facets`, `need_tabs`, `pins`, `model_version`, `rules_version`, and `debug` only with `debug=true`. The fields, the question kinds and the old request names are in [v2-answer-contract.md](v2-answer-contract.md). No top-level `emergency` block (ADR 0039 Decision 54): the emergency is only the emergency question in `questions[]` (`level` 1 = popup band, 3 = soft band; caller `urgency=U-0` gives a `critical` one with hotlines and no options). Each option is `{label, parameter, value, results_count?}`.

**Questions:** each has a `kind`, an `about` and a `level`. Fields: [v2-answer-contract.md](v2-answer-contract.md). Mapping: [v2-rules-engine.md](v2-rules-engine.md), Response contract.

Usage metric: one `norse_search_requests_total` count per request with `search_type="v2"`.

## Left out of this slice

- A `needs=` hard filter: `needs=` never filters. A caller need and a model guess both vote in the ranking; a caller need counts more (ADR 0039 Decision 18).
- `strong_text_match`: gone from the new engine; `match` (`concentrated`, `spread`, `none`) replaces it.
- Tenant context (`hotlines`).
- The `model_version` param.

## `taxonomy` (ISS-2612, ADR 0039 Decision 5)

`taxonomy` is the v1 param (comma list or array, de-duplicated). It reaches `searchHybrid` with the other v1 fields and becomes the hybrid hard scope on `taxonomies.code` (a `keyword` field in `hybrid_search_resources_*`). The scope filters the results and the per-need counts. With no `query` text, classify does not run (Decision 14), no embedding runs, and `needs=` still rank in a relevance order; they never filter (Decision 18).

**A code matches itself and its child codes (v2 only).** `BD-1800` matches `BD-1800`, `BD-1800.2000` and `BD-1800.8200-250`, and never `BD-18000`. A child starts with `.` or `-` after the parent code, so each code becomes a `bool.should` of an exact `term` plus `prefix` queries on `<code>.` and `<code>-`. Several codes stay an OR. This holds for the results and for the per-need counts. v1 `query_type=hybrid&taxonomy=` stays exact. v1 `query_type=taxonomy` (classic index) is unchanged. A prefix query on a `keyword` field walks the sorted term list from the prefix, so it is cheap for a narrow code; the cost is not measured.

`intent.taxonomy` echoes the codes the request sent, as sent (not expanded to children), each as `{value, source: "caller"}`. It is absent when the request sent none.

- Response caching: `GET` declares `@SetCdnCacheTTL(V2_SEARCH_CDN_TTL)` (30 minutes, ADR 0039 Question 11), so a calm answer (band `none`, no emergency question, needs ok) gets `public, max-age=1800, s-maxage=1800` (commit 13905bd). The service calls `markNotStorable` on an answer with an emergency question or a failed check (`decision.cacheable` false), so it gets `no-store` (commit c224627, Decisions 28 and 59). A degraded answer (the "Never stored" list below), `GET` search and pins, is also `no-store`.

## `organization_name`

Optional, on `/v2/search` (GET and POST) and `/v2/search/pins`. It keeps only services whose organization name or alternate name has the words together and in order. Case, accents, punctuation, "&" or "and" (with or without spaces), periods in initials ("Y.W.C.A." or "YWCA"), "St" or "Saint", a leading "The", possessive endings and (in English) word endings such as plurals do not matter. It is a filter (`SearchUtilsService.buildOrganizationNameFilter`), so it composes with the place, the filters and `organization_id`. On an English index other word endings also match (`english_text`, KStem: "Food Banks" finds "Food Bank", "Counsel" finds "Counseling"); the typed small words such as "in" and "of" must still be in the name. Initials do not combine with other word endings ("YWCA Shelters" does not find "Y.W.C.A. Shelter"), and spaced initials ("U. S.") do not match. Other languages match words and possessives only. Blank or over 200 characters: 400.

## Finished-answer cache

`GET` and `POST /v2/search` keep the finished answer in the request Redis, so an equal request skips tenant config, classify, embedding and Elasticsearch. `clarify=step` runs as `auto` and is cut after the answer cache read, so both share one cached answer. Pins (`/v2/search/pins`) are not cached. There is no on/off switch.

- The stored value holds no `intent.query`; a hit puts the request's text back. An answer with the `spread` question is not stored, because its stem repeats the typed words.
- Key: `answer:v2:{tenant}:{sha256}`. The hash covers every validated query field, the POST body, the locale, the rules version and `ANSWER_CACHE_KEY_VERSION` (`src/v2/search/answer-cache-key.ts`). The text is not normalized. Raise `ANSWER_CACHE_KEY_VERSION` when the answer shape changes.
- Lifetime: 300000 ms (5 minutes), a constant. A data publish, a tenant setting change, an env flag change, a model deploy or a new build can show up to one lifetime late.
- Never stored: an answer with the emergency question; an emergency band other than `none`; a failed classify, needs model or emergency check; a failed embedding; a failed, timed-out or partial Elasticsearch call; a failed tenant config read, name match, count or word rarity lookup; an error response. The cutoff probe and word rarity caches do not keep a partial or degraded value either. A new swallowed failure on this path must call `noteDegraded()` (`src/common/degraded/degraded-scope.ts`). Elasticsearch calls made through `MetricsService.observeDownstream` do this by themselves. `noteDegraded()` also means that the list is incomplete: page 1 is `partial` and a later page is a `503` (`PAGE_NOT_READ_TEXT`), unless the answer asks an emergency question. A read that cannot change which services the list holds or their order runs inside `readBesideList` (`filter_counts`, `need_counts`, `label_check`, `more_crisis_lines`, `map_pins`, `need_tabs`, `questions`): its failure only keeps the answer out of the cache. With `tabs=need` a failed tab gives the `need_tabs_failed` notice; with `need_tab` that tab is the list.
- List order: a text list is decided once. The first complete search saves it under `list-order:v2:{tenant}:{sha256}` for 5 minutes (`src/search/internal/ranking/decided-list.ts`, `src/v2/search/request-lists.ts`). The key leaves out `page`, `limit`, `include_pins`, `tabs` and `need_tab`, and names the need tab. A later page reads only its own cards, counts and pins from the saved list, through `showList`, the same function a fresh search uses. It runs no judge, copies or vector read.
- A saved list holds document ids, public group keys, the cutoff, the `nearby` mark, the named organization (its ids and names, and the words of the text that name it) and `weak_match`. It holds no card text and no service key.
- A list is never saved when it is incomplete or when the answer asks an emergency question or wants crisis pins. When one need tab fails or loses a read, no tab list of that request is saved. A shown saved list is not written again, so its 5 minutes do not start over.
- Each list is saved and shown on its own; with crisis pins wanted, none is shown. When the main list is saved and a need tab is not, the main list is shown as saved, and only the tab is decided and saved (the whole list runs beside it, for its cut). When every list of the request is saved, a failed classifier or town read counts as `questions`: the page is `200` and not stored. A leader or follower that the card read does not return is left out. A card read that fails, times out or is partial counts as on a fresh search.
- Metric: `norse_cache_requests_total{cache="v2-answer", result="hit"|"miss"}` and `{cache="v2-list-order"}`. Span attribute `v2.answer_cache_hit` on `v2.search`.
- The classify cache and the embedding cache stay: they still hit for a new page, location or need pick.

## ml-broker failure states

The states and what search does for each live in `src/v2/search/classify-outcome.ts`. Search results return in every state.

- `ok`: needs ok and emergency ok. Normal. Cacheable when band is `none` and the answer holds no emergency question.
- `needs_failed`: no need scores, no urgency (U-X drop), no need questions from the model. The emergency band comes from the emergency signal as normal. Not cacheable.
- `emergency_failed` (emergency missing, unknown status, or error): band `unknown`, needs as normal. Not cacheable.
- `failed` (any thrown error: `unconfigured`, `timeout`, `http`, `network`, `malformed`, or `unexpected`): both signals error, band `unknown`. Not cacheable.

## Typo clauses and the rarity gate (ISS-2793)

The keyword list has two typo-tolerant clauses: one on the general recall fields and one on taxonomy name and description. They cost the most of any clause in the list.

The rule: the keyword list leaves both clauses out when every content word of the search text matches MORE THAN 5 tenant documents (`TYPO_GATE_MAX_DOCS` in `src/search/internal/text-matching/fuzzy-match.ts`). A word with that many documents is spelled correctly. A misspelled word matches almost nothing.

The count comes from the word-rarity request that already runs for every v2 search. It adds one bucket per word (`c{i}`) over the same fields as the recall clause. It is cached per word with the idf (key prefix `search:rarity4:`). No extra Elasticsearch request.

The typo clauses stay in when:

- the rarity lookup failed (the result is null);
- the search text has no content words;
- the search text has 12 or more content words (the word list may be cut, so some words are not counted).

They also stay in when at least one content word has 5 documents or fewer, including 0. v1 search is not changed.

The span `hybrid.word_rarity` carries the boolean attribute `hybrid.typo_clauses`.

Measured on 2026-11-17: on 620 real search texts the gate removes the typo clauses on 59% and cuts the keyword list p50 from 141 ms to 81 ms. 0.8% of 600 synthetic typos are missed. nDCG@10 on 134 graded queries goes from 0.697 to 0.695.

## Tests

`npx jest src/v2/search`; `npx jest --config ./test/jest-e2e.json test/v2-search-versioning.e2e-spec.ts`.

## OpenAPI file

`docs/openapi/v2-search.openapi.json` holds the OpenAPI 3.0 document of `GET /v2/search`, `POST /v2/search` and `GET /v2/search/pins`. The code generates it. The main Swagger document (`/swagger/json`) and the frontend SDK do not contain these routes: `@ApiExcludeController()` stays on the controller until the v2 ADR (ISS-2493) is accepted.

```sh
npm run openapi:v2-search
```

The script builds a documentation controller that inherits the routes and switches the exclusion off for this one document. It needs no Redis, Elasticsearch or secret. A spec fails when the committed file differs from the code, so run the script after each change to a v2 route or DTO and commit the result. Do not edit the file by hand.
