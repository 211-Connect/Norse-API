import type { LineageEventsCollection } from './lineage.ports';

/**
 * The openlineage.events queries, ported from dagster lib/provenance/resolver.py. Every query is
 * scoped to the writer's schema (output_scope): job names (`phone`, `schedule`) are shared by
 * every tenant, so a lookup by job name alone returns whichever tenant ran last.
 */

export interface SemanticBinding {
  app_entity_type: string;
  app_field: string;
  hsds_model: string;
  hsds_field: string;
  resolution_strategy?: string;
  row_bridge_model?: string | null;
}

export interface InputField {
  name?: string | null;
  field?: string | null;
  transformations?: Array<{ type?: string; subtype?: string }>;
}

export interface ColumnLineage {
  transformation: string;
  inputFields: InputField[];
  runId: string | null;
}

/** Binding events live on this app model for every entity (README of the shared fixture). */
export const BINDINGS_MODEL = 'app_organization_full';

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Events whose output is `<schema>.<table>`; the database is left out on purpose. */
export function outputScope(
  schema: string,
  table: string,
): Record<string, unknown> {
  return {
    'outputs.name': {
      $regex: `(^|\\.)${escapeRegex(schema)}\\.${escapeRegex(table)}$`,
      $options: 'i',
    },
  };
}

const NEWEST = { eventTime: -1 } as const;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
const firstOutputFacets = (event: Json): Json =>
  obj(obj((event.outputs as unknown[] | undefined)?.[0]).facets);

export async function semanticBinding(
  events: LineageEventsCollection,
  schema: string,
  entityType: string,
  appField: string,
): Promise<SemanticBinding | null> {
  const event = await events.findOne(
    {
      'job.name': BINDINGS_MODEL,
      'outputs.facets.c211SemanticBindings': { $exists: true },
      ...outputScope(schema, BINDINGS_MODEL),
    },
    NEWEST,
  );
  if (!event) return null;
  const bindings = (obj(firstOutputFacets(event).c211SemanticBindings)
    .bindings ?? []) as SemanticBinding[];
  return (
    bindings.find(
      (b) =>
        String(b.app_entity_type ?? '').toLowerCase() ===
          entityType.toLowerCase() &&
        String(b.app_field ?? '').toUpperCase() === appField.toUpperCase(),
    ) ?? null
  );
}

export async function columnLineage(
  events: LineageEventsCollection,
  schema: string,
  model: string,
  column: string,
): Promise<ColumnLineage | null> {
  const event = await events.findOne(
    {
      'job.name': model,
      [`outputs.facets.columnLineage.fields.${column}`]: { $exists: true },
      ...outputScope(schema, model),
    },
    NEWEST,
  );
  if (!event) return null;
  const fields = obj(obj(firstOutputFacets(event).columnLineage).fields);
  const entry =
    fields[column] ??
    Object.entries(fields).find(
      ([k]) => k.toLowerCase() === column.toLowerCase(),
    )?.[1];
  if (!entry) return null;
  const e = obj(entry);
  return {
    transformation: String(e.transformationDescription ?? ''),
    inputFields: (e.inputFields ?? []) as InputField[],
    runId: (obj(event.run).runId as string | undefined) ?? null,
  };
}

/**
 * Nested lineage for a path inside an object column. The exact path first, then the whole-row
 * entry it falls under (`ORGANIZATION.*`, `ORGANIZATION[].*`), which objects built from whole
 * rows carry until the parser names their columns (ISS-2990).
 */
export async function nestedLineage(
  events: LineageEventsCollection,
  schema: string,
  model: string,
  topColumn: string,
  path: string,
): Promise<ColumnLineage | null> {
  const key = `outputs.facets.c211NestedLineage.fields.${topColumn}.nested`;
  for (const candidate of [path, `${topColumn}.*`, `${topColumn}[].*`]) {
    const event = await events.findOne(
      {
        'job.name': model,
        [key]: { $elemMatch: { path: candidate } },
        ...outputScope(schema, model),
      },
      NEWEST,
    );
    if (!event) continue;
    const nested = (obj(
      obj(obj(firstOutputFacets(event).c211NestedLineage).fields)[topColumn],
    ).nested ?? []) as Json[];
    const entry = nested.find((n) => n.path === candidate);
    if (!entry) continue;
    return {
      transformation: '',
      inputFields: (entry.inputFields ?? []) as InputField[],
      runId: (obj(event.run).runId as string | undefined) ?? null,
    };
  }
  return null;
}

/** True when a candidate's stored transformation is anything but a copy (IDENTITY). */
export function isTransformed(field: InputField): boolean {
  return (field.transformations ?? []).some(
    (t) => t.subtype !== undefined && t.subtype.toUpperCase() !== 'IDENTITY',
  );
}

/** Intermediate stage models carry no row lineage. */
export const isStageModel = (model: string) => /^(stg_|src_|hlp_)/i.test(model);
