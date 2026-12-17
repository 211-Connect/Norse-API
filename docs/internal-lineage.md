# Internal lineage: Value Provenance

`POST /internal/lineage/provenance` answers, for each shown value, where it came from and whether
an edit to it can be written back to its source. Decided in ADR 0039
(architecture-docs `decisions/0039-lineage-resolution-norse-api-internal-surface.md`, decision 12
for the contract); terms in architecture-docs `CONTEXT.md` under *Lineage resolution*. ISS-2997.

## Callers and access

Dagster's configurable deliverers and ServiceNet. `InternalApiGuard` (`x-internal-api-key`) on
every request, whether it reached Norse-API directly or through the gateway; there is no caller
list (removed after #467). Not tenant-scoped: each cell names its Resource Writer.

A caller names its priority lane in `x-lineage-lane`: `interactive` when a person is waiting
(ServiceNet), `bulk` otherwise (Dagster). Without the header the request is `bulk`; any other
value is a 400. Every caller holds the internal key, so the header is trusted like the rest of
the request.

## Field Lineage

`GET /internal/lineage/writers/{resourceWriterId}/fields[?sourcePrefix=AIRTABLE_]` (ISS-2998):
for each column of the writer's ELT models, its `verdict` (`copy`, `id`, `transformed`,
`constant`, or `untraceable` for lineage written before dagster #891), the source columns
counted and the transformation; plus the app-field `bindings`, the `schema` and the `epoch`.
Read from the `c211FieldTrace` facet with dagster's `column_verdict` rule, so the verdict is
Record Push's. `sourcePrefix` is the writer's source-table prefix from Record Push's lineage
spec; without it, source tables are those the lineage reads from a `*_SOURCE` database. The
epoch is the ETag: send `If-None-Match` and an unchanged writer answers 304.

## Request and response

1 to 50 cells; a single lookup is a batch of one. Body limit 2 MB. Send a caller's batches one
after another, not at once: see *Load limits* below. Each cell: `key`,
`resourceWriterId`, `entityType`, `record: {space: staging | search, id}`, an upper-case app
`field`, optional `path` inside an object field, `shownValue` (`string | null`).

Each result, in request order: `key`, `epoch` (the writer run whose row lineage answered),
`contributor` (null until rows record their contributing writer, ISS-3009), `explanation`
(source table and record, candidate columns with raw values, matched column, transformation), and
`eligibility`: eligible with a target, or a refusal with `reason`, `detail` and `settles`.

| Status | Meaning |
| --- | --- |
| 200 | Every cell is a fact the caller may store. |
| 400 | A caller's mistake: unknown Resource Writer, malformed cell, over 50 cells. |
| 401 | No internal key, or a wrong one. |
| 429 | Lineage unavailable: the caller's lane is busy (already running its limit of requests, or its queue is full). `Retry-After` says when to retry; never store. Cells answered before it are cached, so the retry is cheap. |
| 503 | Lineage unavailable for the whole request (a source could not be read, a table is not visible to the reader's role, or the work passed its deadline). Retry; never store. |

The 17 refusal reasons and the five that settle are in `src/lineage/internal/lineage.types.ts`.

## How a cell is answered

In the order the shared lineage fixture fixes (its README in dagster
`lib/provenance/tests/fixtures/lineage_contract/`): the writer's schema from
`SERVICENET.SERVICENET_AUTH.RESOURCE_WRITERS`; a search id translated through `search_engine`
(services by `stagingServiceId`; organizations by `stagingOrganizationId`, else a service naming
them); the field's binding from the `c211SemanticBindings` facet (a `path` reads the entity's
`app_<entity>_full` model instead); the record in `NORSE_STAGING`; `value_superseded` against the
current staging value (the `en` row for translated fields); then row lineage
(`NORSE_ELT.<schema>.PROV_RECORD_LINEAGE`), column lineage (`openlineage.events`), run, tables,
the raw source row, `transformed_field`, and the value match. Values compare as text after the
copy steps (trim, '' as NULL), in the same form as dagster's `values_match`.

**A record with several source rows (ISS-3064).** Row lineage reads every row of the record's
newest run, not only the newest row. A Whatcom or Visions service is built from an Airtable
Resource (a service-at-location row) and the Service it links, so it records both rows. Each
field is answered from the row whose table that field's column lineage names, so a Service field
reads the Service record and a Resource field reads the Resource record. When a field's lineage
names both tables, as `COALESCE(resource.email, service.email)` does, the rows are tried in the
order the lineage names them and the first matching column answers. With no match, the first
row's refusal stands. A record with one source row is answered exactly as before.

## Sources and settings

- **Mongo:** `openlineage.events` in `LINEAGE_EVENTS_DATABASE` (default `openlineage`) and
  `search_engine` through the app's `MONGODB_URI` connection. The Mongo user needs read on both.
- **Snowflake:** `snowflake-sdk` 3.4.1, loaded on the first lineage read with platform detection
  off. Pool of 0–4 connections; JSON columns parsed with `JSON.parse`; driver logs in the temp
  directory. `SNOWFLAKE_ACCOUNT`, `SNOWFLAKE_USERNAME`, `SNOWFLAKE_PRIVATE_KEY` (PEM or base64;
  `SNOWFLAKE_PRIVATE_KEY_PASSPHRASE` if encrypted), `SNOWFLAKE_ROLE`, `SNOWFLAKE_WAREHOUSE`;
  `SNOWFLAKE_PASSWORD` only for local runs. Deployed environments use the orchestration login
  (role SYSADMIN, warehouse SYS_COMPUTE_WH) from the SOPS secret (ADR 0039 decision 10, amended
  2026-12-13). No database grant limits it to reads: the reader issues only SELECTs and refuses
  unknown SQL names (`identifiers.ts`), and every change to it must keep that.
- A missing `PROV_RECORD_LINEAGE` table refuses `no_row_lineage` only when its `NORSE_ELT` schema
  is visible; any other "does not exist or not authorized" is a 503.

## Caching and lanes (ISS-3000)

- **Epoch.** A writer's lineage epoch is its newest `PROV_RECORD_LINEAGE` run id, read at most
  once a minute per process. Answers move to a new run within that minute; there is no
  mid-run unavailability.
- **Answers** are cached in the app Redis (`REDIS_URL`) under `lineage:v1:`, keyed by the epoch,
  the writer, entity type, record, field, path and a hash of the shown value; the caller's `key`
  is not part of it. A new epoch makes old entries unreachable. Final answers are kept 6 hours,
  which bounds the window in which a run has moved the epoch but not yet rewritten its column
  lineage. Settling refusals and `id_not_translated` (search ids are published after the writer
  run) are kept 10 minutes. Field Lineage is kept 10 minutes per writer, epoch and prefix.
  Writers with no epoch are never cached. Errors are never cached.
- **Redis down** never fails a request: the answer is computed and not stored.
- **Coalescing.** Identical work in flight in one process runs once.
- **Lanes.** Every Snowflake query takes one of `LINEAGE_SNOWFLAKE_SLOTS` slots (also the pool
  size). A freed slot goes to the oldest interactive query, then the oldest bulk one. A query
  that finds its lane's queue full, or waits longer than `LINEAGE_QUEUE_WAIT_MS`, makes the
  whole request a 429. Lanes are per pod. Mongo reads are not gated.
- **Redis slow** is Redis down: a read or write with no answer in 1 s is skipped.
- Metrics: `norse_cache_requests_total{cache="lineage-epoch"|"lineage-redis"}`.

## Load limits

Measured on dev on 2026-12-13, with cells evaluated one by one (until ISS-2999): about 0.13 s
per cell, so 50 cells take about 7 s and 100 about 13.5 s. Throughput per pod is fixed (about 7
cells a second with 4 Snowflake connections), and concurrent requests share it evenly: two
50-cell batches at once took about 15 s each, and four at once all passed the gateway's timeout,
none answered. The limits below keep that from happening.

- **Batch size:** at most 50 cells (`MAX_CELLS`). ISS-2999 raises it.
- **Requests per lane:** a pod runs at most `LINEAGE_BULK_REQUESTS` (1) bulk and
  `LINEAGE_INTERACTIVE_REQUESTS` (4) interactive provenance requests at once. One more is a
  429 with `Retry-After` at once, with no queue, so a caller waits instead of slowing down the
  request already running. Field Lineage is not limited this way.
- **Slot wait:** `LINEAGE_QUEUE_WAIT_MS` (5 s), well under the gateway timeout, so the 429 reaches
  the caller.
- **Deadline:** shared work (a cell, an epoch, Field Lineage) that runs past
  `LINEAGE_WORK_DEADLINE_MS` (30 s) answers Lineage Unavailable (503) to everyone waiting on it,
  and is forgotten, so a retry starts fresh instead of joining stuck work. A caller that gives up
  does not stop Norse-API's work; the deadline does.
- **Mongo:** every lineage read carries `maxTimeMS` 10 s.
- **Gateway:** the `/norse-api/internal/lineage` route has a 60 s request timeout (charts,
  `gateway.slowPaths`); every other Norse-API path keeps Envoy's 15 s default.

## Tests

- `provenance-evaluator.contract.spec.ts` runs all 25 cases of the shared fixture, copied to
  `src/lineage/internal/testing/lineage-contract/` (see `SOURCE.md` there; copy it again when
  dagster changes it, never edit it here).
- `src/live/lineage.live.spec.ts`: the fixture's real cases against live Snowflake and Mongo,
  read-only. `NORSE_LIVE_LINEAGE=1 LINEAGE_LIVE_ENV_FILE=<path to .env> npx jest src/live/lineage.live.spec.ts`.
- `npm run openapi:internal-lineage` prints the internal contract.

## Not yet

Set-based batches (ISS-2999), the coverage route (ISS-3001).
