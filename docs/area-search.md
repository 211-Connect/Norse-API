# Area search

How `GET /search` searches an area (a state, county, city or ZIP) instead of a
point, and how a geocoder hit becomes that area. Point searches (`coords` +
`distance`) are unchanged and described in [location-search.md](location-search.md).

The code: `SearchUtilsService.buildRegionFilter`
(`src/search/search-utils.service.ts`), `resolveArea`
(`src/search/internal/area/resolve-area.ts`), `SearchService.withArea`
(`src/search/search.service.ts`), `RegionService.regionOf` / `getSummaries`
(`src/region/internal/region.service.ts`), the grown outlines in
`src/region/internal/region-reach.ts` and `region-reach.service.ts` (with the
Region cores), and the
constants in `src/search/internal/area/area-match.ts`.

## Request

| Param          | Meaning                                                                                                                                                                                                                                                                                                                                 |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `region`       | One or more Region ids, comma list, up to 20: `state:WA`, `county:53033` (5-digit FIPS), `place:5363000` (7-digit Census place GEOID), `place:gnis:01522828` (8-digit GNIS feature id, a [rural community](internal-regions.md#gnis-communities)), `zip:98101`. A resource matching **any** of them is returned. Unknown ids are a 400. |
| `distance`     | Miles past the Region's outline, 0–100 (above 100 is a 400). 0 or absent: the area only. See [The radius](#the-radius).                                                                                                                                                                                                                 |
| `radius_match` | What the radius reaches: `located` (locations) or `serving` (service areas). Absent: the tenant default, else `located`.                                                                                                                                                                                                                |
| `unlocated`    | Which resources with neither a location nor a service area are also returned: `none`, `virtual` (only virtual services) or `all`. Absent: the tenant default, else `virtual`.                                                                                                                                                           |
| `area_match`   | **Deprecated and ignored.** Accepted so old callers still validate. On v2 the answer carries an `old_parameter` notice.                                                                                                                                                                                                                 |

With `region` set, `geo_type` is ignored. `coords`, if also sent, only sets
the origin for `sort=distance`; Norse sends the Region's centroid. Ranking is
the same at every radius: with a Region, `distance` widens which resources
match but is not the scale of hybrid's distance score (`withArea` hands the
area the miles and sets the query's own `distance` to 0).

Every search path uses the same filter: keyword, taxonomy, more-like-this,
hybrid, `/v2/search`, `GET /search/pins`, `GET /v2/search/pins` and printable
directories. `resolveArea` settles the area once per request (it checks the
ids exist, fills the defaults and loads the Region cores and grown outlines),
then the builders pass it to `buildFilters`. The internal services geography
filter (`/internal/services/search`) has its own model
([geography-filter.md](geography-filter.md)).

## The rule

A resource has up to two geographic fields: a **location** (`location.point`,
where it is) and a **service area** (`service_area`, where it serves). Each
shape of an area search has one job:

- the **Region outline** asks who serves this place: a resource whose service
  area reaches into the Region (past a border strip, see
  [Border slivers](#border-slivers)), or whose location is inside it, is
  listed — wherever its office is;
- the **radius** asks how far the visitor will drive past the outline: with
  `distance` > 0, a resource whose location is inside the Region grown by that
  many miles is listed too (`radius_match=located`). With
  `radius_match=serving` the radius reaches service areas instead: a resource
  whose service area reaches into the grown Region.

A resource is listed when either test passes, in one result list. Adding
miles never removes results. By default the radius only reaches locations, so
widening it to 25 miles never pulls in a service whose office is 80 miles
away just because its service area is large.

<svg viewBox="0 0 560 230" width="560" height="230" xmlns="http://www.w3.org/2000/svg" font-family="sans-serif" font-size="12">
  <rect x="60" y="20" width="440" height="190" rx="60" fill="#2563eb" fill-opacity="0.04" stroke="#93c5fd" stroke-width="2" stroke-dasharray="6 4"/>
  <text x="72" y="40" fill="#3b82f6">Region + 10 mi</text>
  <rect x="160" y="70" width="240" height="90" rx="8" fill="#2563eb" fill-opacity="0.08" stroke="#2563eb" stroke-width="2"/>
  <text x="170" y="88" fill="#2563eb">Region (e.g. Toppenish)</text>
  <circle cx="250" cy="125" r="7" fill="#2e7d32"/>
  <text x="262" y="129" fill="#2e7d32">A ✓</text>
  <circle cx="440" cy="120" r="7" fill="#2e7d32"/>
  <text x="430" y="145" fill="#2e7d32">B ✓</text>
  <circle cx="540" cy="80" r="7" fill="#c62828"/>
  <rect x="380" y="140" width="170" height="60" rx="8" fill="#2e7d32" fill-opacity="0.15" stroke="#2e7d32"/>
  <text x="520" y="65" fill="#c62828">D ✗</text>
  <text x="400" y="190" fill="#2e7d32">C: serves the Region ✓</text>
</svg>

A: located in the Region. B: located within 10 miles of it. C: its service
area overlaps the Region (wherever its office is). D: located 30 miles away,
with a service area that misses the Region — out with the default
`radius_match=located`. With `distance=0` B is out too.

`unlocated` adds resources with **neither** field. They cannot be placed
anywhere, so they match every area search or none:

| `unlocated`         | Resources with neither a location nor a service area              |
| ------------------- | ----------------------------------------------------------------- |
| `none`              | left out                                                          |
| `virtual` (default) | only virtual services (`location.physical_address.type: virtual`) |
| `all`               | all of them, including physical services missing their address    |

A virtual service with a service area passes the outline test like any other.
It has no location, so the radius never reaches it, and it sorts last under
`sort=distance`.

"Overlaps" is Elasticsearch `intersects`: sharing any part of the Region, not
covering all of it. For service areas that part has to reach past the
Region's border strip ([Border slivers](#border-slivers)). "Inside" is
`intersects` on a point, so a location on the Region's border counts as
inside.

## Border slivers

Service areas and Region outlines come from different sources, each
simplified on its own, so along a shared border they cross back and forth in
strips typically 100–500 m wide (rarely 750 m). Plain `intersects` counts such
a strip as serving the Region: a Yakima County search listed a Tacoma shelter
whose service area stops at the county line, and in county searches of six
211s 12–56 % of the service-area matches were only strips (ISS-2954).

So the service-area test matches the Region's **core**: its outline pulled in
from every edge by **750 m**. A service area is listed when it intersects the
core, that is, when it reaches more than 750 m into the Region. A part of a
Region narrower than 1.5 km (a downtown ZIP, an island) would vanish and is
kept whole, so a small Region is matched on its full outline. A service area
wholly inside the Region always reaches the core (no match in the validation
below came only from `within`, which cost 200–600 ms per uncached count, so
it is not tested).

Unchanged, on the full outline: locations (an office on the border is still
inside), the radius (it grows the full outline), address searches
(`service_area contains point`, see [location-search.md](location-search.md)),
and the Region drawn on the map.

How the core is built (`coreGeometry`, Turf `@turf/simplify` and
`@turf/buffer`):

1. Simplify the outline with the finest tolerance (0.0001°, about 11 m, then
   0.0005°, 0.001°, 0.005°) that leaves at most 4,000 points. An inward buffer
   of a very detailed edge is costly, so a coastline is simplified further.
2. Buffer each polygon part inward by 750 m on its own. A part too narrow to
   survive is kept whole, so a service area inside it still matches. Holes
   grow by the same inset.
3. If the core has more than 2,000 points, start again with the next
   tolerance.

`RegionReachService.core` builds it once per Region and keeps it in memory
(shared with the grown outlines: 500 entries, 1 h) and Redis
(`region_core:v1:<inset m>:<id>`, 7 days; the inset in the key means a new
`CORE_INSET_KM` never reads a core built with the old one). A Region with no usable outline is
remembered as having no core. A Region whose core cannot be built (the
`regions` read fails, Turf throws) uses its full outline, as before, with a
warning in the log; the answer is not cached (see below) and it is tried again
on the next search.

Real outlines (Washington data, measured with a 1 km inset; 750 m is
similar): a county core has 85–410 points (3–17 KB,
1–17 ms on a cache miss), Washington State 1,430 points (57 KB, 24 ms). The
core is sent inline (`geo_shape` with `shape`). The request a client sends
does not change.

### Validation (2026-12-17)

Production `resources_en`, read-only, 43 Regions in six 211s (WA, OH, IL, PA,
IA, MN): 16 counties (Yakima, King, Pierce, Spokane, Kitsap, Clark, San Juan,
Franklin OH, Cuyahoga, Delaware OH, DuPage, Dauphin, Lebanon, Polk IA, Story,
Hennepin), 15 cities (Tacoma, Seattle, Spokane, Bellevue, Everett, Kent,
Vancouver, Yakima, Columbus, Minneapolis, Des Moines, Harrisburg, Naperville,
Aurora, Bloomington) and 12 ZIPs: 385,232 resources whose service area
intersects the outline. A match is judged real when the overlap is at least
0.5 % of the service area or 1 % of the Region (Dagster's ISS-2908 rule).
Elasticsearch, with the cores this code builds, returned the same counts
the offline measurement predicted on the 16 Regions checked.

|                       | All 43 Regions | Without Columbus |
| --------------------- | -------------: | ---------------: |
| Resources             |        385,232 |          374,346 |
| Slivers today         |         71,872 |           69,795 |
| Slivers still listed  |          1,060 |              147 |
| Real overlaps dropped |            245 |              245 |
| Right                 |        99.66 % |          99.90 % |

The new filter never lists a resource the old one did not. Columbus keeps
913 "slivers" at every inset tried: service areas made of many small pieces
that touch the city with one piece far inside it, not border strips, so no
inset changes them. Dropped real overlaps are small service areas (a ZIP or a
town) straddling the line by less than 750 m (Naperville ZIP 60540 34,
DuPage 23, Polk 15); the query cannot tell a small service area from a large
one, so no Region inset keeps them.

How the inset was chosen: insets of 150 m–1.25 km, and rules with two or
three Region-size tiers (thresholds 50–3,000 km², a tier may skip the shrink)
scored on the same matches. Wrong, without Columbus:

| Rule                       | Wrong |
| -------------------------- | ----: |
| 400 m                      | 4,770 |
| 500 m                      | 1,849 |
| 600 m                      |   839 |
| **750 m**                  |   392 |
| 1 km                       |   424 |
| 1.25 km                    |   840 |
| 750 m, 250 m under 200 km² |   830 |

The best tiered rule was one error better than 750 m on all 43 Regions, and
worse on Regions it was not chosen on (50 random half splits: choose on one
half, score on the other; flat inset 669 wrong on average, two tiers 869,
three tiers 918). A small-Region tier hurts: shrinking a downtown ZIP by
250–600 m leaves a small core that neighbouring ZIP-sized service areas miss
(Harrisburg ZIP 17101: 448 dropped at 600 m, none at 750 m, where it is kept
whole). Below 600 m border strips come back by the thousand.

Latency (Elasticsearch `took`, median of 8, request cache off; two runs a
day apart with 1 km and 750 m / 250 m cores, production load varied by up to
50 % between them): with a text
query −4 to +17 ms; a filter-only count +2 to +33 ms for most counties and
cities, up to +122 ms for Hennepin County (48,000 matches) and +72 ms for
Washington in one run, faster in the other.

The ServiceNet services index (`/internal/services/search`,
[geography-filter.md](geography-filter.md)) still matches the full outline.

## The radius

The Region's outline grown by `distance` miles on every side (a buffer with
round corners): it always contains the Region, and reads as "Toppenish +
10 mi". `RegionReachService` builds it once per Region and miles and keeps it
in memory (500 entries, 1 h) and Redis (`region_reach:v1:<id>:<miles>`,
7 days; outlines change only when Dagster reloads them, with the same ids).

How it is built (`reachGeometry`, Turf `@turf/simplify` and `@turf/buffer`):

1. Simplify the outline (Douglas–Peucker, 0.001°, about 110 m).
2. Buffer it by `distance` plus the simplify tolerance in miles, times
   1/cos(half an arc step) so the straight segments of each round corner
   stay outside the true circle.
3. If the result has more than 2,000 points, start again with a coarser
   tolerance (0.005°, 0.02°, 0.05°); the padding grows with it.

So the grown outline always covers every point within `distance` miles of
the Region, and may reach up to the tolerance (about 0.1 mi with the first
one) plus 0.5 % further: errors only ever add results, never drop them. Turf
buffers in an azimuthal projection centred on the Region, so for a very large
Region (Alaska) distances far from its centre stretch by a few percent.

Real outlines (Washington data): a county or a place grows to 40–200 points
(1–6 KB), Washington to 100–420 points (4–17 KB), in 3–150 ms on a cache miss.

The outline test still names each Region by id (`indexed_shape`); the grown
outlines are sent inline (`geo_shape` with `shape`), because they are not in
any index. The request a client sends is still only `region` + `distance`, so
`GET /search` stays CDN-cacheable. A Region whose grown outline cannot be
built (Turf throws, Elasticsearch is down) is searched as its outline only,
with a warning in the log.

A Region read is **found**, **not there** or **not read**. Not there is a 400
(`Unknown Region id`; `GET /regions/:id` answers 404). Not read (a failed shard,
a timeout) is never a 400 or 404: the existence check answers 502/503, and a
lost outline, core or radius marks the search degraded, so the answer is
`no-store`.

Draw the same shape with `GET /regions/:id?distance=<miles>`: it returns the
Region plus `distance` and `reach_geometry`, the grown outline (or `null`
when it could not be built).

## Tenant defaults

`radius_match` and `unlocated` default per tenant from the CMS search
settings (Payload, search tab), which Payload writes to Redis DB 2 under
`search_config:<tenantId>` as `radius_match` and `unlocated_in_area_search`
(`SearchConfigCache`). A caller's params always win. An unset or invalid
tenant value falls back to `located` / `virtual`. A cache written
before `unlocated_in_area_search` existed holds the boolean
`include_unlocated_in_area_search` instead: `true` reads as `all`. A cache
may still hold the retired `area_match`; it is not read. The defaults matter
for callers that send neither param (Keeper, agents) so they get the tenant's
behavior. `/v2/search` ignores the tenant `unlocated_in_area_search` default
and uses `virtual` unless the caller sends `unlocated` (Lucas 2026-11-18).

## Response

An area search adds `resolved_location`:

```json
{
  "resolved_location": {
    "regions": [
      {
        "id": "county:53033",
        "type": "county",
        "name": "King County, WA",
        "state": "WA",
        "centroid": { "lat": 47.49, "lng": -121.83 }
      }
    ],
    "distance": 10,
    "radius_match": "located",
    "unlocated": "virtual"
  }
}
```

It is absent for `coords` searches and searches with no location. The
outline is not in the search response (2–40 KB per Region, and it would repeat
on every page and on `/search/pins`): fetch it once from
`GET /regions/:id` (`x-tenant-id` required, like every public route), which
returns `{ id, type, name, state, centroid, geometry, fips?, zip?, attribution? }`,
plus `distance` and `reach_geometry` with `?distance=`. Compute the bounding
box from `reach_geometry` (else `geometry`) to fit the map.

## A state's counties and places

`GET /regions?state=WA&types=county,place` (`x-tenant-id` required) lists every
county and/or place of one state, without geometry, sorted by name. Norse's
SEO landing-page settings use it to let an admin pick the Regions that get
pages (Norse `docs/landing-pages.md`). `types` takes `county` and `place`
(a comma list or repeated params; absent means both). ZIPs and states are not
listed.

Each item is `{ id, type, name, state }`. Places add `slug` and `place_type`
from the catalog, and `county_id`: the county whose boundary contains the
place's centroid (a `geo_point`), so a place spanning two counties has exactly
one, and `null` when none contains it. `county_id` costs one search per county
of the state (an `indexed_shape` `within` query on `centroid`), eight at a
time; plain searches, as the read-only Elasticsearch guard rejects
`_msearch`. Washington (39 counties, 616 places) takes about 3 s, so callers
cache the answer; the catalog changes only when Dagster publishes. The list
is the global catalog: it does not say which Regions a tenant serves.

## Geocoder hit → Region

`GET /geocoding/forward` (Mapbox) adds to each hit its own `name`, its
`state_code` and `region_id`, the Region it is an area of. A client that
lets a person pick a place sends `region=<region_id>` (with `distance` for
miles past it) when it is set, and `coords` (with a radius) when it is null.

| Mapbox `place_type`                                                     | Region                           | How                                                                                                                                                                      |
| ----------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `region` (a US state)                                                   | `state:XX`                       | by the state code                                                                                                                                                        |
| `postcode`                                                              | `zip:NNNNN`                      | by the ZIP itself                                                                                                                                                        |
| `district`                                                              | `county:FIPS`                    | the county in the same state whose shape contains the hit's point                                                                                                        |
| `place`                                                                 | `place:GEOID` or `place:gnis:ID` | the place in the same state whose shape contains the hit's point **and** whose name (or an alias, e.g. `Aberdeen city`) equals the hit's name, ignoring case and accents |
| anything else (`address`, `poi`, `neighborhood`, `locality`, `country`) | none                             | a point                                                                                                                                                                  |

`region_id` is null — so the client falls back to `coords` + radius, today's
behavior — when:

- the place has no Region yet: only Washington places are seeded today,
  other states' cities follow when their places are loaded;
- the ZIP has no Region: PO-box-only ZIPs (e.g. `21021`) are not in the
  Census ZCTA shapes;
- the name does not match: Mapbox's name differs from the Region's name and aliases (a
  translated name in a non-English locale, an unincorporated community whose
  point lies inside a differently named CDP).

A hit never widens to a larger Region: a city without a place Region does not
become its county. The lookup runs once per geocoder cache miss and is cached
with the hit (`geocode:forward:v2:…`, 7 days). A failed lookup leaves the
hit a point rather than failing the geocode. OpenCage hits get no
`region_id`.

## Printable directories

`defaultQueryConfig.regionId` scopes a directory to a Region. Query sources
with no location of their own (`region` or `coords`) then search that Region,
and `defaultQueryConfig.radius` (when the source has no `distance`) is miles
past its outline, capped at 100; null searches the Region only.
`defaultQueryConfig.coords` stays as the distance-sort origin.
`defaultQueryConfig.areaMatch` is deprecated and ignored: it is still stored
and returned, and a request that sends it gets `Deprecation: true`.
Directories without `regionId` behave as before.

## POST /search

Deprecated. It existed only to carry a GeoJSON `geometry` body for
`geo_type=boundary`, which `region` replaces. It answers with a
`Deprecation: true` header and logs `Deprecated POST /search called
(tenant=…, geo_type=…)` on every call. Once that log stays empty for a few
weeks, the endpoint and `SearchResourcesBodyDto` are removed.
