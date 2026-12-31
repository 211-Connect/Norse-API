import type { LineageEventsCollection } from './lineage.ports';
import { BINDINGS_MODEL, outputScope, SemanticBinding } from './lineage-events';

/**
 * Field Lineage (ADR 0039, ISS-2998): for one Writer ELT project, how each HSDS column relates
 * to its source columns. Read from the c211FieldTrace facet the producer stores (dagster #891),
 * with column_verdict's rule from dagster lib/provenance/column_trace.py, so the verdict is
 * exactly Record Push's. Never parses SQL.
 */

export type StepKind = 'copy' | 'id' | 'other';
export type Verdict =
  'copy' | 'id' | 'transformed' | 'constant' | 'untraceable';

export interface LeafEntry {
  table: string | null;
  field: string;
  steps: StepKind[];
  /** The leaf's place in a COALESCE it passes through unchanged (dagster ISS-3096). */
  rank?: number;
}

/**
 * A fallback column's sources in the writer's order (ISS-3096): when every source leaf passes
 * unchanged through one COALESCE (its only non-copy step) and carries its place there, the
 * writer publishes the first non-empty of them. Record Push places a new record's value in the
 * first. Null for any other column, or for a trace written before leaves carried a rank.
 */
export function fallbackOrder(
  leaves: readonly LeafEntry[],
  isSourceTable: (table: string) => boolean,
): string[] | null {
  const rooted = leaves.filter(
    (l) => l.table !== null && isSourceTable(l.table),
  );
  const ranked = rooted.every(
    (l) =>
      typeof l.rank === 'number' &&
      l.steps.filter((k) => k !== 'copy').length === 1 &&
      !l.steps.includes('id'),
  );
  if (!ranked) return null;
  const order = [...rooted]
    .sort((a, b) => (a.rank as number) - (b.rank as number))
    .map((l) => `${l.table}.${l.field}`);
  const distinct = [...new Set(order)];
  const ranks = new Set(rooted.map((l) => l.rank));
  // Two sources at one place would leave the order undecided.
  return distinct.length >= 2 && ranks.size === distinct.length
    ? distinct
    : null;
}

/**
 * An id or copy column's link fields as the producer stored them (dagster ISS-3107, ISS-3117),
 * "TABLE.FIELD", kept
 * only in the writer's source tables. Null when none are stored, so a trace from before links
 * reads as "no links known", never as "no links".
 */
export function linkFields(
  stored: unknown,
  isSourceTable: (table: string) => boolean,
): string[] | null {
  if (!Array.isArray(stored)) return null;
  const links = stored
    .filter((l): l is string => typeof l === 'string' && l.includes('.'))
    .map((l) => l.toUpperCase())
    .filter((l) => isSourceTable(l.slice(0, l.lastIndexOf('.'))));
  return links.length > 0 ? links : null;
}

/**
 * dagster column_verdict: only leaves in the writer's source tables count. None is a constant;
 * a key built from record ids is an id; one source column reached only through value-keeping
 * steps is a copy; anything else is transformed.
 */
export function columnVerdict(
  leaves: readonly LeafEntry[],
  isSourceTable: (table: string) => boolean,
): { verdict: Exclude<Verdict, 'untraceable'>; sources: string[] } {
  const rooted = leaves.filter(
    (l) => l.table !== null && isSourceTable(l.table),
  );
  const sources = [
    ...new Set(rooted.map((l) => `${l.table}.${l.field}`)),
  ].sort();
  const steps = rooted.flatMap((l) => l.steps);
  if (rooted.length === 0) return { verdict: 'constant', sources };
  if (steps.includes('id')) return { verdict: 'id', sources };
  if (steps.every((k) => k === 'copy') && sources.length === 1)
    return { verdict: 'copy', sources };
  return { verdict: 'transformed', sources };
}

export interface FieldLineageColumn {
  table: string;
  column: string;
  verdict: Verdict;
  sources: string[];
  transformation: string | null;
  /** A fallback's sources, first-read first; null when the column is not one (ISS-3096). */
  fallback: string[] | null;
  /**
   * Source link fields, nearest first ("AIRTABLE_RESOURCE.PHONES"). For an id column, how its row
   * came to belong to the record it names (dagster ISS-3107); for a copy column, the link field
   * whose linked record the value was read from (ISS-3117). Null for a transformed or constant
   * column, or for a trace written before the producer stored links.
   */
  links: string[] | null;
}

export interface FieldLineageBinding {
  entityType: string;
  appField: string;
  table: string;
  column: string;
  strategy: string;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
const facetsOf = (event: Json): Json =>
  obj(obj((event.outputs as unknown[] | undefined)?.[0]).facets);

/**
 * Source tables, when the caller gives no prefix: the bare names of the tables a column's
 * columnLineage inputs name in a *_SOURCE database (where the writers land raw data).
 */
function sourceTablesOf(columnLineage: Json): Set<string> {
  const tables = new Set<string>();
  for (const entry of Object.values(columnLineage)) {
    for (const input of (obj(entry).inputFields ?? []) as Json[]) {
      const parts = String(input.name ?? '').split('.');
      if (parts.length === 3 && /_SOURCE$/i.test(parts[0]))
        tables.add(parts[2].toUpperCase());
    }
  }
  return tables;
}

/** The Field Lineage of one ELT model's newest event. */
export function columnsOfEvent(
  event: Json,
  sourcePrefix: string | null,
): FieldLineageColumn[] {
  const facets = facetsOf(event);
  const table = String(obj(event.job).name ?? '');
  const columnLineage = obj(obj(facets.columnLineage).fields);
  const trace = facets.c211FieldTrace
    ? obj(obj(facets.c211FieldTrace).fields)
    : null;
  const sourceTables =
    sourcePrefix === null ? sourceTablesOf(columnLineage) : null;
  const isSourceTable = (t: string) =>
    sourcePrefix !== null
      ? t.toUpperCase().startsWith(sourcePrefix)
      : sourceTables!.has(t.toUpperCase());
  const columns = new Set([
    ...Object.keys(columnLineage),
    ...Object.keys(trace ?? {}),
  ]);
  return [...columns].sort().map((column) => {
    const description = obj(columnLineage[column]).transformationDescription;
    const entry = trace ? obj(trace[column]) : null;
    if (!entry || !Array.isArray(entry.leaves)) {
      // Lineage written before the producer stored traces (dagster #891): no verdict.
      return {
        table,
        column,
        verdict: 'untraceable',
        sources: [],
        transformation: (description as string) ?? null,
        fallback: null,
        links: null,
      };
    }
    const { verdict, sources } = columnVerdict(
      entry.leaves as LeafEntry[],
      isSourceTable,
    );
    return {
      table,
      column,
      verdict,
      sources,
      transformation:
        verdict === 'copy'
          ? null
          : String(entry.transformationDescription ?? description ?? '') ||
            null,
      fallback:
        verdict === 'transformed'
          ? fallbackOrder(entry.leaves as LeafEntry[], isSourceTable)
          : null,
      links:
        verdict === 'id' || verdict === 'copy'
          ? linkFields(entry.links, isSourceTable)
          : null,
    };
  });
}

/** Every ELT model event of a writer schema, newest per model. */
export async function eltEvents(
  events: LineageEventsCollection,
  schema: string,
): Promise<Json[]> {
  const docs = await events.find(
    {
      'job.namespace': { $regex: '^dbt_elt\\.' },
      'outputs.facets.columnLineage': { $exists: true },
      'outputs.name': {
        $regex: `(^|\\.)${schema.replace(/[^A-Za-z0-9_]/g, '')}\\.[^.]+$`,
        $options: 'i',
      },
    },
    { eventTime: -1 },
  );
  const newest = new Map<string, Json>();
  for (const doc of docs) {
    const model = String(obj(doc.job).name ?? '');
    if (!newest.has(model)) newest.set(model, doc);
  }
  return [...newest.values()];
}

export async function bindingsOf(
  events: LineageEventsCollection,
  schema: string,
): Promise<FieldLineageBinding[]> {
  const event = await events.findOne(
    {
      'job.name': BINDINGS_MODEL,
      'outputs.facets.c211SemanticBindings': { $exists: true },
      ...outputScope(schema, BINDINGS_MODEL),
    },
    { eventTime: -1 },
  );
  if (!event) return [];
  const bindings = (obj(facetsOf(event).c211SemanticBindings).bindings ??
    []) as SemanticBinding[];
  return bindings.map((b) => ({
    entityType: String(b.app_entity_type),
    appField: String(b.app_field).toUpperCase(),
    table: String(b.hsds_model),
    column: String(b.hsds_field),
    strategy: String(b.resolution_strategy ?? 'direct_match'),
  }));
}
