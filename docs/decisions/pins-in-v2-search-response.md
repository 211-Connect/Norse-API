# v2 search returns the map pins in its own response

## Status

Proposed (Lucas item 13, 2026-12-10). Supersedes the separate `/v2/search/pins` call for Norse (Norse PR #1331 and the pins-membership plan). `/v2/search/pins` stays for other callers.

## Context

Norse drew its map from a second request, `GET /v2/search/pins`. That request re-ran the search, so the map and the list could disagree on membership, and the map call cost a full extra search (measured on the demo 2026-12-10: 756 ms p50 for 'food' Seattle, 976 ms for 'homless' with Housing and Food, 1095 ms for statewide 'food').

## Decision

- `GET /v2/search?include_pins=true` adds `pins`: one entry `{ id, lat, lng, name, service_at_location_id, group_key?, needs }` for every located location of the kept set, after the relevance cut and the filters, before paging.
- The pins come from the same prepared request as the page (same filters, same kept ids). The page and the pins share one membership by construction.
- `needs` holds the need codes the location is tagged with, so a caller shows one need tab without a request.
- Opt-in: absent or `false` sends no `pins` and makes no extra read. The v2 answer cache key already holds the whole query, so the two forms never share an entry.
- A failed pin read leaves `pins` out and marks the answer not storable. The page stays valid.
- A weak match with no `needs` has no hits, so its `pins` is empty.
- When fusion does not run (no text query and no picks, a v1 ranking, or a non-relevance sort), the kept set is not bounded, so `pins` is left out and no extra read runs. A caller then uses `/v2/search/pins`, which has its own 10,000 limit.
- `/v2/search/pins` ignores `include_pins`.
- A caller treats an absent `pins` as "not sent" and falls back to `/v2/search/pins`, never as "no pins". Only `pins: []` means no pins.

## Size

A folded kept set holds at most 100 services (`RRF_LIST_SIZE`) with at most 11 locations each (`PINS_PER_GROUP`), so at most 1,100 pins, about 140 KB. No cap is added. Measured kept sets: 82 to 136 pins, 11 to 18 KB.

## Consequences

- One request for the list and the map, and the map no longer waits on a second search.
- The pins read runs in parallel with the page read: one extra Elasticsearch query per request that asks for pins.
- The response contract grows by one optional field and one query parameter; `docs/openapi/v2-search.openapi.json` is regenerated.
