# Printable guides

Printable guides are Norse's ready-made PDFs that anonymous visitors print
for their area (HLC211 milestone 3). The guide templates live in Norse's
Payload CMS (`guide-templates`, see Norse `docs/guides.md`), not here: Norse
sends the template's sections and searches with each request, and this API
resolves them to resources. Nothing is stored.

Printable directories (`docs/printable-directories.md`) are the stored,
owner-edited variant; guides reuse their preview resource shape so Norse
renders both with the same PDF components.

## Endpoint

`POST /printable-guides/public/preview?locale=<locale>` — module
`src/printable-guide/`, controller `PrintableGuidePublicController`.

- Public, no sign-in. `x-tenant-id` is required (`TenantMiddleware`): the
  tenant decides the data blend and the area-match settings. The
  `LocaleMiddleware` checks `?locale=` against `accept-language`.
- Body (`GuidePreviewRequestDto`):
  - `region` — a Region id (`state:WA`, `county:53053`, `place:5370000`,
    `zip:98402`). Searched as the area's shape with the tenant's
    `radius_match`/`unlocated` settings, as `GET /search` does with `region`.
  - `coords` `{ latitude, longitude }` — the distance origin; without
    `region`, a radius search of `distance` miles around it. With only
    `region`, the origin is the region's centroid (`RegionService`
    summary).
  - `removeDuplicates` (default `true`).
  - `sections[]` (1–20): `id` (echoed), `heading` and `description` already
    in the requested locale, `maxResources` (1–100), `sources[]` (1–10) of
    `{ queryType: 'taxonomy' | 'text', query }`.
- Response (`GuidePreviewResponseDto`): `locale`, `region`, `generatedAt`,
  and per section `id`, `heading`, `description`, `maxResources`,
  `resources[]` of `{ id, resource }` (the printable directory preview
  resource).
  `?view=list` leaves out each resource's service area outline
  (`docs/resource-list-view.md`).

The bounds (20 sections × 10 sources) cap one request at 200 searches;
Norse's templates are far smaller. Norse also puts the route behind Arcjet.

## How sections are filled

`PrintableGuideService.preview`:

1. Every source of every section runs as the tenant's own search in the
   area (`TenantSearchService`, see below), all in parallel, sorted by distance from the origin
   (after the tenant's pinned resources unless its pinned mode is `ignore`), so
   a city's guide lists the city's places before the rest of its county.
   Without an origin (the centroid lookup failed) it falls back to
   relevance. Each fetches `maxResources` plus
   headroom (25 with `removeDuplicates`, else 10; the search's own bounds
   25–300 apply), so losing hits to earlier sections or to hits that fail
   to load doesn't leave a section short.
2. `pickSectionIds` fills sections in order: sources in order, search
   order within each, no repeats within a section, at most `maxResources`;
   with `removeDuplicates`, a resource is kept only in the first section
   that has it. The limit applies after duplicates are removed.
3. The picked ids are loaded in one `ResourceService.findManyByIds` batch.
   A hit that fails to load gives its slot to the next hit: pick again
   without it and load the newcomers, at most 3 rounds. Loaded resources
   are matched by the requested hit id, which can differ from the
   resource's own `_id` (the response carries the latter).

A section with no resources is returned empty; Norse decides what to show.

## v1 or v2 search

`TenantSearchService` (`src/v2/search/tenant-search.service.ts`) picks the
search, for guides and printable directories alike, so print lists what the
tenant's search page does: v2 when the tenant has `enableV2Api` on and
`V2_SEARCH_ENABLED=true`, else v1. On v2 it asks no questions
(`clarify=never`), returns one entry per site (`group_by=location`) and sends
a taxonomy source as a taxonomy scope. A v2 failure fails the request; it is
not retried on v1.

Guides also send `town=off`: on v2 a place named in a source's text would
otherwise replace the guide's area.

## Tests

`printable-guide.service.spec.ts`: picking (duplicates, limits, order) and
the preview flow with mocked search and resource services, on v1 and v2.
