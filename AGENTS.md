# AGENTS.md — Norse API

Agent-facing reference for working in this repo.

## What this service is

Norse API is a NestJS backend in the [211-Connect](https://github.com/211-Connect) ecosystem.
It sits between the **Norse** frontend (`https://github.com/211-Connect/Norse`, Next.js) and
downstream services (Elasticsearch, MongoDB, ML Broker, Mapbox, Opencage, Umami). It:

- serves resource/taxonomy/organization search backed by Elasticsearch,
- proxies AI search classification/re-ranking to an ML Broker (see
  [docs/ai-search-classification.md](docs/ai-search-classification.md)),
- stores favorites, favorite lists, printable directories, taxonomy scorecards in MongoDB,
- **is the source of truth for the OpenAPI spec that generates the Norse frontend's API SDK.**

## ⚠️ OpenAPI is a contract — read this before touching any controller/DTO

The Norse frontend runs `npm run generate:api-sdk` against this service's
`/swagger/json` document to generate its typed API client (`src/lib/api/generated/*`
in the frontend repo). This means:

- **Every** public endpoint needs accurate `@ApiTags`, `@ApiResponse`, `@ApiBody`,
  `@ApiQuery`/`@ApiHeader` decorators, and every DTO needs `@ApiProperty` on all fields
  (including `required`, `enum`, `default`, nested types).
- Changing a field name, type, optionality, or response shape is a **breaking change**
  for the generated frontend SDK, not just an internal refactor. Treat it like a public API change.
- Prefer additive changes (new optional fields, new endpoints) over renames/removals.
  If a rename/removal is unavoidable, call it out explicitly as a breaking change.
- New request/response types must be `class-validator`/`class-transformer` DTO classes
  with Swagger decorators — do not model them as bare interfaces/types or new Zod schemas
  (Zod remains only in the places it's already used: header parsing, see
  [src/common/dto/headers.dto.ts](src/common/dto/headers.dto.ts)).
- After changing controllers/DTOs, sanity-check the generated document is still sensible:
  run the app and hit `GET /swagger/json`, or open `/swagger`.
- If you don't have access to the Norse frontend repo in this workspace, still write
  decorators as if a consumer's SDK generator is reading them literally — don't skip
  `@ApiProperty`/`@ApiResponse` because "it still works at runtime".

## Request lifecycle (order matters)

0. `requestIdMiddleware` (all requests, first in `configureHttp`) — sets `req.id` and
   `x-request-id` (a UUIDv7) — see [docs/observability.md](docs/observability.md#request-and-search-ids).
1. `ServiceProviderMiddleware` (all routes) — attaches `req.cacheService`, `req.configService`.
   Then `AnalyticsContextMiddleware` (search v1, search v2 and resource controllers,
   `ANALYTICS_CONTEXT_CONTROLLERS`) — reads the analytics context headers into
   `req.analyticsContext`; Norse's own only from the gateway consumer `norse-web`; never
   rejects a request — see [docs/analytics-context-headers.md](docs/analytics-context-headers.md).
2. `TenantMiddleware` (only controllers registered in [src/app.module.ts](src/app.module.ts)) —
   validates `x-tenant-id` (must be a UUID) and, if present, that `?tenant_id=` matches it.
   Throws `400` otherwise. **Every tenant-scoped request must carry `x-tenant-id`.**
3. `LocaleMiddleware` (subset of controllers) — parses `accept-language` into `req.locale`.
4. Guards, in whatever order a controller applies them, e.g.:
   - `KeycloakGuard` ([src/auth/guards](src/auth/guards)) — user auth, populates `@User()`.
   - `ArcjetGuard` ([src/common/guards/arcjet.guard.ts](src/common/guards/arcjet.guard.ts)) — bot/abuse protection via Arcjet; only active when `ARCJET_KEY` is configured, otherwise the guard is a no-op. It never blocks (`isDenied()` is logged, not enforced) — check before assuming it blocks traffic.
   - `InternalApiGuard` — requires `x-internal-api-key` for internal-only routes.
5. Global `ValidationPipe` (class-validator) runs with `whitelist: false` /
   `forbidNonWhitelisted: false` for now — see migration note below.
6. Global `HttpExceptionFilter` shapes all error responses with tenant/request metadata.

## Validation: class-validator vs Zod

- **New code**: use `class-validator` + `class-transformer` DTO classes with
  `@ApiProperty` decorators (see [src/search/dto/ai-search-predict-query.dto.ts](src/search/dto/ai-search-predict-query.dto.ts)
  for the pattern: `@IsString`, `@IsOptional`, `@Type(() => Number)`, etc.).
- **Do not** add new Zod schemas. Zod is legacy, kept only for header parsing
  ([src/common/dto/headers.dto.ts](src/common/dto/headers.dto.ts), applied via
  `ZodValidationPipe`) until the migration finishes.
- The global `ValidationPipe` currently has `whitelist: false`. Don't rely on it stripping
  unknown properties — it will be flipped to `true` once Zod is fully removed; write DTOs
  as if whitelisting were already on (declare every field you expect).
- Analytics event payloads (queued for the analytics writer) are DTOs too, checked with
  `validateSync` with `whitelist`, `forbidNonWhitelisted` and `forbidUnknownValues` on — see
  [docs/analytics-event-contract.md](docs/analytics-event-contract.md).

## Module map (`src/`)

| Module                       | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search/`                    | Resource search (`SearchService`/`HybridSearchService`) + AI classification/re-rank proxy (`AiSearchService`) to ML Broker. See [docs/ai-search-classification.md](docs/ai-search-classification.md). the `organization_id` filter scopes results to one organization by its stable id — see [docs/organization-search.md](docs/organization-search.md). The opt-in `relevance_cutoff` param trims low-relevance hybrid results — see [docs/relevance-cutoff.md](docs/relevance-cutoff.md). How `coords`/`distance`/`geo_type` filter, rank and sort results (including results with no map point, and `distance` 0 meaning no radius) — see [docs/location-search.md](docs/location-search.md). Area search (`region`, `area_match`, `include_unlocated`, `resolved_location`; the deprecated `POST /search`) — see [docs/area-search.md](docs/area-search.md).                                                                                                                                                          |
| `v2/rules/`                  | Deterministic clarification rules engine for `/v2/search` (bands, need states, ranked questions); pure functions, called by `v2/search/` — see [docs/v2-rules-engine.md](docs/v2-rules-engine.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `v2/search/`                 | Flag-gated `GET /v2/search` (`V2_SEARCH_ENABLED`, one global switch, no tenant gate): classify (ml-broker), rules engine, hybrid search, intent and clarification (the emergency question first) in the response. Draft shapes until ISS-2493 — see [docs/v2-search.md](docs/v2-search.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `resource/`                  | Single-resource lookups (MongoDB). `GET /internal/resources/ids` lists a tenant's ids with `contentChangedAt` for Norse's sitemap job (internal key, keyset cursor) — see [docs/resource-id-listing.md](docs/resource-id-listing.md). Endpoints returning many resources take `?view=list`, which leaves out `serviceArea` — see [docs/resource-list-view.md](docs/resource-list-view.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `taxonomy/`                  | HSIS taxonomy tree lookups.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `taxonomy-scorecard/`        | Taxonomy scorecard customization; see [docs/taxonomy-scorecard-customization.md](docs/taxonomy-scorecard-customization.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `favorite/` `favorite-list/` | User favorites, backed by MongoDB, gated by `KeycloakGuard`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `organization/`              | Organization lookups (typeahead search + detail). See [docs/organization-search.md](docs/organization-search.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `printable-directory/`       | Printable directory generation; public + authenticated controllers — see [docs/printable-directories.md](docs/printable-directories.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `printable-guide/`           | Printable guides: stateless public `POST /printable-guides/public/preview` resolving a Norse guide template for an area — see [docs/printable-guides.md](docs/printable-guides.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `geocoding/`                 | Mapbox/Opencage geocoding wrappers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `region/internal/`           | Unpublished, not tenant-scoped Region typeahead and lookup (states, counties, places, ZIPs) over the ES `regions` alias, for ServiceNet's Geography filter and gateway API clients: a gateway API key or the internal key (`GatewayOrInternalKeyGuard`) — plus `POST /internal/regions/pin-check`, which the Dagster geocoder uses to check a batch of pins against their named town and ZIP (ISS-3043). See [docs/internal-regions.md](docs/internal-regions.md) and, for how the four internal routes fit together, [docs/geography-filter.md](docs/geography-filter.md). Other modules import only its public surface, `region/internal/index.ts` (`REGIONS_INDEX`, `REGION_ID_PATTERN`, `regionIdMessage`, `RegionService.assertExist`/`getSummaries`/`regionOf` via `RegionServiceModule`). `region/public/` serves one Region's outline at `GET /regions/:id` for maps and a state's counties and places at `GET /regions` for the SEO landing-page region picker — see [docs/area-search.md](docs/area-search.md). |
| `suggestion/`                | Search/autocomplete suggestions — always returns combined taxonomy+organization typeahead results in one round trip (delegates the taxonomy half to `TaxonomyService`) — see [docs/organization-search.md](docs/organization-search.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `service/`                   | Service detail by id (MongoDB). `service/internal` holds the unpublished, internal-key-guarded (not tenant-scoped) services search, facets and taxonomy-names routes ServiceNet's record selector uses (facets and the lookup name taxonomy codes from each writer's ES `taxonomy_terms` reference), which apply ServiceNet Withholdings read by reference from MongoDB `sharing_withheld_*` (read-only) — see [docs/internal-services-search.md](docs/internal-services-search.md) and [docs/geography-filter.md](docs/geography-filter.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `lineage/internal/`          | Internal, not tenant-scoped Value Provenance for Dagster and ServiceNet (ADR 0039): `POST /internal/lineage/provenance` and Field Lineage under `InternalApiGuard`; answers cached in the app Redis by lineage epoch, Snowflake queries in priority lanes (`x-lineage-lane`). Reads `openlineage.events` and `search_engine` (Mongo) and Snowflake (`snowflake-sdk`, loaded lazily) — see [docs/internal-lineage.md](docs/internal-lineage.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `short-url/`                 | URL shortening/redirects.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `analytics/`                 | Umami-backed analytics endpoints, with an internal-only surface (`analytics/internal`) and an LRU + Redis two-tier cache (`ANALYTICS_*` env vars). Also stores hourly per-crawler counts pushed by Norse (MongoDB, not Umami) — see [docs/crawler-traffic.md](docs/crawler-traffic.md) and the older [docs/blocked-traffic.md](docs/blocked-traffic.md). `analytics/contract/` holds the analytics event payload DTOs — see [docs/analytics-event-contract.md](docs/analytics-event-contract.md). `analytics/v2/context/` reads the analytics context headers into `req.analyticsContext` (Norse's only from the gateway consumer `norse-web`) — see [docs/analytics-context-headers.md](docs/analytics-context-headers.md). `analytics/v2/ingest/` is `POST /analytics/v2/events`, where Norse (`norse-web` only) posts the events Norse-API cannot see (cache-hit searches, browser events) — see [docs/analytics-event-contract.md](docs/analytics-event-contract.md#events-from-norse-post-analyticsv2events).                        |
| `cms-config/`                | Tenant/orchestration config sourced from a CMS, cached via `cms-redis.service.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `auth/`                      | Keycloak-based auth guard/services.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `health/`                    | Health check endpoint.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `metrics/`                   | Prometheus metrics served on `GET /metrics` for scraping.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `common/`                    | Cross-cutting: config, guards, middleware, filters, decorators, Mongoose schemas, request-scoped cache service. `common/elasticsearch/es-call.ts` is the shared ES error mapping (HttpException passes, timeout `503`, else `502`, optional per-call mapper). `common/testing/` holds test-only read-only ES/Mongo clients.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `live/`                      | **Test-only.** Live stress specs against a real Elasticsearch (and optionally Mongo), skipped unless `NORSE_LIVE_ES=1` — see [docs/geography-filter.md](docs/geography-filter.md#live-test-against-a-real-cluster). Like `common/testing/`, excluded from `nest build` by `tsconfig.build.json`; `src/common/testing/build-exclusion.spec.ts` enforces it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

## Adding a new endpoint

### DTO location

DTOs live in the owning module's own `dto/` folder, e.g. `src/<module>/dto/<name>-query.dto.ts`
and `src/<module>/dto/<name>-response.dto.ts`. Do **not** put feature DTOs in
`src/common/dto/` — that's reserved for genuinely cross-cutting concerns (currently just
header parsing, [src/common/dto/headers.dto.ts](src/common/dto/headers.dto.ts)) — and don't
scatter DTOs loosely at the module root. If the module has a `dto/index.ts` barrel, export
every new DTO from it.

### Controllers are thin

Controllers handle HTTP concerns only: route/version decorators (`@Get`/`@Post`,
`@Version('1')`), `@ApiOperation`/`@ApiResponse`, resolving `tenantId`/headers/auth
context via guards and decorators, and delegating to a service method. Controllers
should not contain business logic, downstream calls (Elasticsearch/MongoDB/HTTP
clients/cache), or domain branching — trivial parameter marshaling (picking fields
off a DTO to pass into a service call) is fine, decision-making logic is not.

### Services own business logic

All business logic lives in services: downstream calls, domain rules/branching,
orchestration across multiple downstream calls, and caching strategy. Services are
the layer that throws `HttpException` subclasses directly when a domain error occurs
(not the controller) — matching the error-mapping convention described in Tenancy &
security rules below (`503` for downstream timeouts, `502` for failed/non-2xx
downstream calls). If a module needs multiple services (e.g. one per external
integration, one for caching, one for config), keep each focused on a single
responsibility rather than building a "god service" — split by concern and have the
controller (or one orchestrating service) compose them.

### Checklist: adding an endpoint to an existing module

1. **Internal/service-layer type** (if the module has a types layer, e.g. `types/service/`) —
   define the shape returned by the service method and export it from the module's types
   barrel.
2. **Query DTO** (if the endpoint takes query params) — `src/<module>/dto/<name>-query.dto.ts`,
   using `class-validator`/`class-transformer` decorators (`@IsString`, `@IsOptional`,
   `@Type(() => Number)`, etc.). Extend a shared base query DTO if the module already has one,
   rather than duplicating common fields.
3. **Response DTO** — `src/<module>/dto/<name>-response.dto.ts`, implementing the internal
   type where one exists, with `@ApiProperty` on **every** field (including `required`,
   `enum`, `default`, nested types — see the OpenAPI contract section above).
4. **Register both DTOs** in the module's `dto/index.ts` barrel, if present.
5. **Service method** — implement the business logic, following the module's existing
   pipeline conventions (caching strategy, downstream calls, error mapping to `503`/`502`
   per the Tenancy & security rules below).
6. **Controller route** — add `@Get`/`@Post` with `@Version('1')`, `@ApiOperation`,
   `@ApiResponse({ status: 200, type: <ResponseDto> })`; resolve tenant id from the
   `x-tenant-id` header and any auth context from guards; delegate to the service method.
7. **No module/`app.module.ts` wiring needed** — the controller and its providers are
   already registered when you're extending an existing module.
8. **Tests** — add or extend a `*.spec.ts` alongside any service/controller you touch
   (see Testing conventions below).
9. **Sanity-check** the generated OpenAPI document (`GET /swagger/json` or `/swagger`)
   after adding the DTOs/route, per the OpenAPI contract section above.

### Creating a brand-new module (rarer)

Scaffold `<module>/dto/`, `<module>.controller.ts`, `<module>.service.ts`, and
`<module>.module.ts`; register the new module in `src/app.module.ts` imports; apply
`TenantMiddleware`/guards as needed following the request lifecycle order described above.

## Tenancy & security rules

- Tenant id always comes from the `x-tenant-id` header, never from the request body —
  the ML Broker/AI search docs call this out explicitly, and it generalizes to every module.
- Never forward inbound end-user auth headers to downstream services (ML Broker, etc.);
  downstream auth is service-owned (e.g. `x-api-key` set server-side from `ML_BROKER_API_KEY`).
- Internal-only routes should use `InternalApiGuard` (`x-internal-api-key`) and/or live under
  an `internal/` submodule (see `analytics/internal`).
- A route that is genuinely not tenant-scoped opts out of the global `TenantScopeGuard`
  with `@NotTenantScoped()` ([src/auth/gateway/gateway-principal.ts](src/auth/gateway/gateway-principal.ts))
  and must carry another guard in its place — the internal services routes use
  `InternalApiGuard`, the Region routes `GatewayOrInternalKeyGuard` (a gateway key or
  the internal key, failing closed; `InternalKeyOrGatewayGuard` only warns until
  `TENANT_CONFIG_KEY_ENFORCE` is on). It exempts from tenant scope only; gateway identity and permissions still run.
- Don't log secrets (`ML_BROKER_API_KEY`, Keycloak tokens, etc.).
- Downstream failures: broker/service timeout → `503`; non-2xx/failed request → `502`
  (established pattern in the AI search module — reuse it for new proxied integrations).

## Testing conventions

- Jest, colocated `*.spec.ts` next to the file under test, `rootDir: src` (see
  [package.json](package.json)).
- Unit tests use `Test.createTestingModule` with hand-rolled `jest.fn()` mocks for
  providers (Mongoose models via `getModelToken`, external clients, etc.) — see
  [src/favorite/favorite.service.spec.ts](src/favorite/favorite.service.spec.ts).
  Don't reach for a mocking library; follow this existing pattern.
- Run `npm run test` for unit tests, `npm run test:e2e` for e2e
  ([test/app.e2e-spec.ts](test/app.e2e-spec.ts)), `npm run test:cov` for coverage.
- Add/update a `*.spec.ts` alongside any service/controller you touch or add.
- Test-only helpers live in `src/common/testing/` or `src/live/`, both excluded from
  the production build. Production code must not import from them (the
  build-exclusion spec fails if it does); add any new test-only directory to
  `tsconfig.build.json` `exclude` and to that spec.

## Documentation

- When adding or substantially changing a **complex feature** (new module, non-trivial
  proxy/integration, multi-step workflow, or anything a future agent couldn't infer
  from the code alone) add or update a doc under [docs/](docs/), following the existing
  style (see [docs/ai-search-classification.md](docs/ai-search-classification.md),
  [docs/printable-directories.md](docs/printable-directories.md),
  [docs/taxonomy-scorecard-customization.md](docs/taxonomy-scorecard-customization.md)).
- Link the new doc from the module map above so it stays discoverable.
- Small/self-explanatory changes (a new DTO field, a bug fix, a straightforward CRUD
  endpoint) don't need a doc — use judgment, don't create docs for trivial changes.

## Dependency deprecation rule

- No direct dependency may be locked at a version npm marks deprecated. CI runs
  `bash scripts/check-deprecated.sh` before building the image; it fails on any hit.
- Run it locally after touching `package.json`/`package-lock.json`. The only way past a
  hit is to upgrade the package — or, when that is genuinely blocked, add the package to
  [scripts/deprecated-allowlist.txt](scripts/deprecated-allowlist.txt) with a comment
  saying why it is blocked and what would unblock it.
- **NestJS 10 is unmaintained** (`@nestjs/core ^10.4`, no release since 2026-01-10). New
  packages must stay NestJS 10-compatible until the framework upgrade: check peer ranges
  against `@nestjs/* ^10.4` before adding or bumping (e.g. `nestjs-pino` 4.x, not 5.x).
  The framework upgrade itself is a separate, out-of-scope project.
- Telemetry conventions (sampling, resource attributes, log fields, URL privacy) are in
  [docs/observability.md](docs/observability.md).

## Build & run

- `npm install`, `npm run build`, `npm run start:dev` (watch mode), `npm run lint`.
- Swagger UI at `/swagger`, raw OpenAPI JSON at `/swagger/json` (this is what the
  frontend SDK generator consumes — see the OpenAPI section above).
- Env vars are documented in [.env.template](.env.template) and mapped in
  [src/common/config/configuration.ts](src/common/config/configuration.ts) — add new
  vars to **both** when introducing config.
- `analytics-db/` holds the hand-written SQL migrations of the Analytics V2 database, run
  with dbmate by the analytics writer when it starts, never by the app — see [analytics-db/README.md](analytics-db/README.md).
  dbmate reads its own `analytics-db/.env`, not the app's `.env`. `compose.yaml` starts the local
  analytics Redis and database (`docker compose up -d`); the app itself needs neither to run.
- `src/analytics/v2/writer/` is the analytics writer: a plain Node process, apart from the Nest
  app, that stores the queued analytics events in that database (`npm run analytics-writer`,
  same image with another command) — see
  [src/analytics/v2/writer/README.md](src/analytics/v2/writer/README.md). It must not import
  Nest modules or the contract DTOs, and it reads its own `.env` next to it.

## Bootstrap & integrations

- [src/main.ts](src/main.ts) sets up the global `HttpExceptionFilter`, the global
  `ValidationPipe` (see whitelist note above), Helmet, and — through
  [src/common/http/configure-http.ts](src/common/http/configure-http.ts), which the
  e2e specs call too — CORS and URI API versioning (ISS-2496). The path picks the
  version: `/v1/search` is v1, `/v2/search` is v2
  ([src/common/versioning/api-version.ts](src/common/versioning/api-version.ts)). A
  v1 route uses `V1_AND_LEGACY` (the default for a controller without `@Version`),
  so it also answers at the legacy unversioned path (`/search`) while the gateway
  still strips `/norse-api/v1`. A path no route is declared under is a 404.
  `x-api-version` no longer picks a version: `1` is ignored, anything else is a
  `400` from `ApiVersionMiddleware`, which also sets `x-norse-api-release` on every
  response (ISS-2482). `pathVersionOf` is the one place that reads the version from
  a path. Swagger lists the unversioned paths only (`setup-swagger.ts`) and is
  served at `/swagger` and `/v1/swagger`.
- [src/app.module.ts](src/app.module.ts) wires infra providers and registers domain
  modules: Redis cache (`cache-manager-redis-store`), a Redis-backed rate limiter, and
  the MongoDB connection (Mongoose).
- External integrations used by services: Elasticsearch (search/resource/taxonomy),
  Mapbox/Opencage SDKs (geocoding), the ML Broker (AI search), and Umami (analytics).

## Skills

Domain skills live under `.agents/skills/` (MongoDB schema/query/search, Elasticsearch
ES|QL, NestJS best practices) and are tracked in [skills-lock.json](skills-lock.json).
Use them for relevant tasks (e.g. Mongoose schema changes, ES|QL analytics queries,
NestJS architecture questions) but always reconcile their suggestions with the
conventions in this file — repo conventions win over generic skill advice. Review any
skill-generated code for correctness and security before accepting it.

## Cross-system stewardship

Start from the issue and local code. If investigation finds or may find an
endpoint, DTO, API version, data store, queue/event, or authentication boundary,
follow `../architecture-docs/SKILL.md`: discover the actual boundary, then use
the catalog for impact and evidence. Update it when the boundary changes and
run `npm run validate` there.
