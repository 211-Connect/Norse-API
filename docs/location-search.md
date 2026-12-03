# Location in resource search

How the public resource search (`GET` / `POST /search`, keyword and hybrid)
uses a caller's location: which results it filters out, how it ranks the rest,
and how it sorts. ServiceNet's internal services search has its own rules, in
[geography-filter.md](geography-filter.md). Searching an area (state, county,
city, ZIP) with `region` instead of a point is in [area-search.md](area-search.md);
with `region` set, nothing on this page applies except the sort origin.

The code is `SearchUtilsService.buildFilters` and `buildSortClause`
(`src/search/search-utils.service.ts`), shared by keyword and hybrid search, and
`HybridSearchService`'s scoring functions (`src/search/hybrid-search.service.ts`).

## Where it applies

Every resource search path builds its geo filters with the same
`buildFilters`, so the filter table below holds for all of them. Each row is
pinned by a test (`search.service.filter.spec.ts`, `hybrid-search.service.spec.ts`,
"ISS-2755").

| Route (`x-api-version: 1`)               | `query_type`                                        | Builder                                 | Distance score    |
| ---------------------------------------- | --------------------------------------------------- | --------------------------------------- | ----------------- |
| `GET` / `POST /search`                   | `text` (keyword; empty text = match-all)            | `SearchService.buildClassicRequest`     | none              |
| `GET` / `POST /search`                   | `taxonomy` (code list or complex `AND`/`OR` object) | same                                    | none              |
| `GET` / `POST /search`                   | `more_like_this`                                    | same                                    | none              |
| `GET` / `POST /search`                   | `hybrid` (with text, browse, or text-only fallback) | `HybridSearchService.searchHybrid`      | yes               |
| `GET /search/pins`                       | any of the above                                    | the same builder as `/search`           | same as `/search` |
| `GET /search/predict`, `/search/re-rank` | —                                                   | ML broker only, no Elasticsearch search | n/a               |

## Inputs

| Param      | Meaning                                                                                                                                                               |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `coords`   | `lon,lat` of the searcher. Without it, nothing below applies: no geo filter, no distance ranking, and `sort=distance` falls back to relevance.                        |
| `distance` | Radius in whole miles. **`0`, the default, means no radius filter.** Norse sends `0` when the user picks "Any" in the distance dropdown, and when no distance is set. |
| `geo_type` | Omitted (default), `proximity`, or `boundary`.                                                                                                                        |
| `geometry` | GeoJSON shape in the `POST` body, for `boundary` only.                                                                                                                |
| `sort`     | `relevance` (default), `distance`, `name`, `organization`.                                                                                                            |

## What a result carries

Each result has at most one of each:

- `location.point` (`geo_point`), its map point. It is missing when the
  location has no coordinates. **A location typed `virtual` never has one**:
  the Dagster connectors drop it, even when the source sends coordinates.
- `service_area` (`geo_shape`), the area the service says it serves.

A result without a point can only be placed by its service area. The data
rules that keep that true are in dagster-data-orchestration
`docs/search-readiness-mapping-rules.md`.

## Filters

With `coords`, a result must pass these. "Point" means `location.point`.

| `geo_type`  | `distance` | Result **with** a point                                        | Result **without** a point         |
| ----------- | ---------- | -------------------------------------------------------------- | ---------------------------------- |
| omitted     | > 0        | service area contains `coords` **and** point within `distance` | service area contains `coords`     |
| omitted     | 0          | service area contains `coords`                                 | service area contains `coords`     |
| `proximity` | > 0        | point within `distance` (service area ignored)                 | service area contains `coords`     |
| `proximity` | 0          | **no geo filter**                                              | **no geo filter**                  |
| `boundary`  | ignored    | service area intersects `geometry`                             | service area intersects `geometry` |

Consequences:

- **A result with neither a point nor a service area** is never returned by a
  coordinate search, except `proximity` with `distance` 0, which returns
  everything.
- **Default mode drops results whose service area doesn't cover the searcher,
  even when they are next door.** In the ISS-2755 repro, Massena Wellness
  Center (0.4 mi from the search point) is missing from default-mode results
  for "counseling" near Massena, NY. Use `proximity` for "near me" searches.
- `boundary` needs a `POST` body. `GET` returns `400`.

Before ISS-2755, the `proximity` row admitted a result without a point
unconditionally, so it matched every proximity search in the tenant.

## Ranking (hybrid search only)

Keyword search has no distance score. Hybrid search adds a distance score to
the text and semantic scores (`boost_mode: sum`):

- `25 × gauss(location.point)`, with origin `coords`, offset 0 and decay 0.5
  at the scale. Scale is `distance` miles, or 5 miles when `distance` is 0. A
  result at the search point gets +25; one at the scale distance gets +12.5.
- **The distance score applies only to results that have a point.** An
  Elasticsearch decay function scores a document that lacks the field as 1,
  the same as one at the origin, so before ISS-2755 a result without a point
  got the full +25.
- **v2 only (`/v2/search`): a result without a point scores as if it sat at
  the scale distance** (5 miles by default, else `distance`;
  `VIRTUAL_DISTANCE_IN_SCALES` = 1). A second function with filter "no
  `location.point`" adds a flat +12.5. A service closer than the scale still
  beats a virtual service of equal relevance. Picked on 2026-11-18 from a
  sweep of 30 real wa211 queries at 4 WA points, against fixed distances of
  3, 5, 10 and 15 miles. A fixed 10 miles gave +1.6 at the default scale
  (almost no change) and +22.4 at `distance=25` (almost the full +25). v1
  keeps the rules below. `sort=distance` does not change: results without a
  point still sort last.
- In v1, a result without a point usually gets **0** from distance. The exception
  follows from one Elasticsearch rule: a document that matches **no** score
  function scores 1. Two functions have no filter and match every document:
  - the semantic function, present whenever the query is embedded;
  - the priority function, present in the default `boost` pinned mode.

  So a result without a point gets **+1** only when both are absent:
  - no embedding: a **browse search** (no query text), or the **text-only
    fallback** when the embedding call fails;
  - **and** the tenant's `pinned_resources_mode` is `top` or `ignore`.

  Measured on the live index on 2026-11-12, for results without a point:
  - distance function alone, without the new filter: 25 (the bug);
  - distance function alone, with the filter: 1;
  - with the filter plus the priority function, on results with priority 0: 0.

- The weight (25) and default scale (5 mi) are constants, `GEO_GAUSS_WEIGHT`
  and `GEO_DEFAULT_SCALE_MI`. Payload's hybrid-search config shows geo-boost
  weight and scale fields, but Norse-API doesn't read them: `SearchConfigCache`
  has no geo fields.

## Sorting

- `sort=distance` with `coords`: nearest first (`_geo_distance` on
  `location.point`). **Results without a point sort last**: their sort value
  is `Infinity` (checked against the live index on 2026-11-12). Without
  `coords`: by relevance.
- `sort=relevance` means score. The exception is keyword search with
  `query_type=taxonomy` and `coords`, where it means distance (taxonomy
  matching is binary, so score carries no signal). Hybrid search has no such
  exception.
- Pinned/priority tiers come **before** distance:
  - Keyword search: `priority` first, unless the tenant's pinned mode is
    `ignore`.
  - Hybrid search: `pinned` then `priority`, only in `top` mode.
- A final tiebreak on id keeps paging stable.

## v2 simple location model (`/v2/search`, 2026-11-23)

Everything here is v2 with a text query. v1 and an empty query do not change.

- **Filter:** a region filters by its shape, `coords` with `distance` above 0
  filter by radius, and with neither the tenant is the only scope.
- **Fusion always:** every text query fuses the keyword, vector, taxonomy and
  need lists, under every sort, with or without `coords`. A failed list is
  logged and the other lists fuse. The weak-match judges need the keyword and
  the vector list both. Only when every list fails does the search fall back
  to the summed request.
- **Near you:** with `sort=relevance`, `coords` and no region, a low-weight
  (0.5) proximity list joins the fusion. Services with no map point get no
  vote. Region searches have no such list.
- **Nearest first (`V2_NEAR_FIRST`, on unless `false`, 2026-12-02):** v2
  `sort=distance` with `coords` first cuts the fused top 100 with a stricter
  version of the fused cut (keep score >= 0.5 of the top score, at least the
  first 10 ids stay; relevance sort keeps 0.2 and 20), then sorts the kept set
  by pure miles (`_geo_distance`; services with no map point last). On 212
  labelled searches this lifted P@10 from .265 to .421, with no search under
  10 results (median kept 39 of 100). The relevance sort has no distance
  bands: near-you stays a low-weight nudge. With the switch off, `sort=distance`
  uses the relevance cut (0.2 and 20) and no `nearby` is sent. The cut also
  needs `V2_CUTOFF_WINDOW` on and `relevance_cutoff` not `off`.
- **`nearby` notice (same switch):** with a point and no region, in both sorts,
  `nearby` is `none` when no service of the kept (cut) set with a map point is
  under 25 miles (Norse shows "We didn't find good matches nearby."), else
  `some`. Phone and online services do not count. Absent when there is no
  point, an area search, another sort, a weak match, the switch off or the
  distance read failed or was unreadable (a failed read is never `none`), or the cut fell back to the probe. Crisis and name-claim pins are not counted.
- **Kept set:** the first 100 ids of the fused order. The page request filters
  to those ids, so `hits.total` is the kept count and a page past the 100th
  result is empty. There is no summed tail.
- **Sort only re-orders the kept set:** relevance keeps the fused order,
  distance with `coords` sorts by miles (services with no map point are not
  hidden and sort last: their sort value is `Infinity`; the summed path gives them the fixed distance weight), name and organization sort A-Z.
- **Counts and pins:** the need counts use the base filters plus the kept ids,
  with no map-point filter on any request. Map pins for a text query use the same kept
  set. Weak match is not checked on pins.

## Who sends what

- **Norse UI:** `coords` and `distance` (`0` for "Any"), no `geo_type`, so
  default mode.
- **API consumers** such as Keeper: often `geo_type=proximity` with a
  `distance`.

Changing any row of the filter table changes results for one of them. It is a
behaviour change on a public contract, so update the `geo_type` description
in `search.controller.ts` and `dto/search-query.dto.ts` with it, and give
consumers notice (ISS-2485).
