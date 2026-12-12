# Internal lineage: Value Provenance

`POST /internal/lineage/provenance` answers, for each shown value, where it came from and whether
an edit to it can be written back to its source. Decided in ADR 0039
(architecture-docs `decisions/0039-lineage-resolution-norse-api-internal-surface.md`, decision 12
for the contract); terms in architecture-docs `CONTEXT.md` under *Lineage resolution*. ISS-2997.

## Callers and access

Dagster's configurable deliverers and ServiceNet. `InternalApiGuard` (`x-internal-api-key`) on
every request. A request that came through the gateway must also carry an external id listed in
`LINEAGE_ALLOWED_CALLERS`; an empty list refuses every gateway caller. Per-route Unkey
permissions (ISS-3025) replace the list. Not tenant-scoped: each cell names its Resource Writer.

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

1 to 1,000 cells; a single lookup is a batch of one. Body limit 2 MB. Each cell: `key`,
`resourceWriterId`, `entityType`, `record: {space: staging | search, id}`, an upper-case app
`field`, optional `path` inside an object field, `shownValue` (`string | null`).

Each result, in request order: `key`, `epoch` (the writer run whose row lineage answered),
`contributor` (null until rows record their contributing writer, ISS-3009), `explanation`
(source table and record, candidate columns with raw values, matched column, transformation), and
`eligibility`: eligible with a target, or a refusal with `reason`, `detail` and `settles`.

| Status | Meaning |
| --- | --- |
| 200 | Every cell is a fact the caller may store. |
| 400 | A caller's mistake: unknown Resource Writer, malformed cell, over 1,000 cells. |
| 401 / 403 | No internal key / gateway caller not on the allowlist. |
| 503 | Lineage unavailable for the whole request (a source could not be read, or a table is not visible to the reader's role). Retry; never store. |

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

## Sources and settings

- **Mongo:** `openlineage.events` in `LINEAGE_EVENTS_DATABASE` (default `openlineage`) and
  `search_engine` through the app's `MONGODB_URI` connection. The Mongo user needs read on both.
- **Snowflake:** `snowflake-sdk` 3.4.1, loaded on the first lineage read with platform detection
  off. Pool of 0–4 connections; JSON columns parsed with `JSON.parse`; driver logs in the temp
  directory. `SNOWFLAKE_ACCOUNT`, `SNOWFLAKE_USERNAME`, `SNOWFLAKE_PRIVATE_KEY` (PEM or base64;
  `SNOWFLAKE_PRIVATE_KEY_PASSPHRASE` if encrypted), `SNOWFLAKE_ROLE`, `SNOWFLAKE_WAREHOUSE`;
  `SNOWFLAKE_PASSWORD` only for local runs. Production uses the read-only role and warehouse from
  ISS-2994's grants.
- A missing `PROV_RECORD_LINEAGE` table refuses `no_row_lineage` only when its `NORSE_ELT` schema
  is visible; any other "does not exist or not authorized" is a 503.

## Tests

- `provenance-evaluator.contract.spec.ts` runs all 25 cases of the shared fixture, copied to
  `src/lineage/internal/testing/lineage-contract/` (see `SOURCE.md` there; copy it again when
  dagster changes it, never edit it here).
- `src/live/lineage.live.spec.ts`: the fixture's real cases against live Snowflake and Mongo,
  read-only. `NORSE_LIVE_LINEAGE=1 LINEAGE_LIVE_ENV_FILE=<path to .env> npx jest src/live/lineage.live.spec.ts`.
- `npm run openapi:internal-lineage` prints the internal contract.

## Not yet

Set-based batches (ISS-2999), the epoch cache and priority lanes (ISS-3000), the coverage route
(ISS-3001).
