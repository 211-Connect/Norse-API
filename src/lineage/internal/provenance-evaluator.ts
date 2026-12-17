import {
  columnLineage,
  ColumnLineage,
  InputField,
  isStageModel,
  isTransformed,
  nestedLineage,
  semanticBinding,
} from './lineage-events';
import { identifier, parseFqn, tableName } from './identifiers';
import { pickKeyColumn } from './key-column';
import {
  LineageEventsCollection,
  LineageWarehouse,
  RowLineage,
  SearchIds,
  WarehouseRow,
} from './lineage.ports';
import {
  Candidate,
  CellResult,
  Explanation,
  ProvenanceCell,
  refusal,
  RefusalReason,
} from './lineage.types';
import { asText, jsonValue, TypedValue, valuesMatch } from './value-text';

/** The locale whose translation row is the value a person sees (shared fixture README, step 5). */
const DISPLAY_LOCALE = 'en';

export interface EvaluatorSources {
  events: LineageEventsCollection;
  search: SearchIds;
  warehouse: LineageWarehouse;
}

/** Where a cell's value lives in staging, after addressing and binding. */
interface Target {
  /** The staging table the record is checked in (the row bridge's, for a translation). */
  recordTable: string;
  /** Reads the current staging value of the cell from its record row. */
  current: (row: WarehouseRow, recordId: string) => Promise<TypedValue>;
  /** Column (or nested) lineage for the cell. */
  lineage: () => Promise<ColumnLineage | null>;
  nested: boolean;
  label: string;
}

/**
 * Value Provenance for one cell (ADR 0039 decisions 6, 7, 12), in the order the shared lineage
 * fixture's README fixes: writer schema (done by the caller), id translation, binding, record in
 * staging, value_superseded, then row lineage, column lineage, run, tables, source row,
 * transformed_field, value match. Throws LineageUnavailableError when a source cannot be read.
 */
export async function evaluateCell(
  cell: ProvenanceCell,
  schema: string,
  sources: EvaluatorSources,
): Promise<CellResult> {
  const result = (
    reason: RefusalReason,
    detail: string,
    more: Partial<Pick<CellResult, 'epoch' | 'explanation'>> = {},
  ): CellResult => ({
    key: cell.key,
    epoch: more.epoch ?? null,
    contributor: null,
    explanation: more.explanation ?? null,
    eligibility: { eligible: false, refusal: refusal(reason, detail) },
  });

  // 2. The record's staging id.
  let recordId = cell.record.id;
  if (cell.record.space === 'search') {
    const translated = await translate(
      sources.search,
      cell.entityType,
      cell.record.id,
    );
    if (!translated) {
      return result(
        'id_not_translated',
        `${cell.entityType} search id ${cell.record.id}`,
      );
    }
    recordId = translated;
  }

  // 3. The binding (or, for a nested path, the entity's app model).
  const target = await resolveTarget(cell, schema, sources);
  if ('reason' in target) return result(target.reason, target.detail);

  // 4. The record in staging.
  const row = await sources.warehouse.stagingRow(
    schema,
    target.recordTable,
    recordId,
  );
  if (!row) {
    const lineage = await sources.warehouse.rowLineage(schema, recordId);
    return lineage !== 'absent' && lineage.length > 0
      ? result(
          'stale_row_lineage',
          `${schema}.${target.recordTable} has no row ${recordId}`,
        )
      : result(
          'record_not_found',
          `${schema}.${target.recordTable} has no row ${recordId}`,
        );
  }

  // 5. The value the person saw must still be the staging value.
  const current = await target.current(row, recordId);
  if (!valuesMatch(current, cell.shownValue)) {
    return result(
      'value_superseded',
      `${target.label}: staging now holds ${JSON.stringify(asText(current))}`,
    );
  }

  // 6. Row lineage: the source rows of the record's newest run (all share its run id).
  const rowLineages = await sources.warehouse.rowLineage(schema, recordId);
  if (rowLineages === 'absent') {
    return result(
      'no_row_lineage',
      `${schema} has no PROV_RECORD_LINEAGE table`,
    );
  }
  if (rowLineages.length === 0)
    return result(
      'no_row_lineage',
      `${schema}.PROV_RECORD_LINEAGE: ${recordId}`,
    );
  const rowLineage = rowLineages[0];
  const epoch = rowLineage.runId;

  const lineage = await target.lineage();
  if (!lineage || lineage.inputFields.length === 0) {
    return result('no_column_lineage', target.label, { epoch });
  }
  if (!rowLineage.runId || rowLineage.runId === 'manual') {
    return result(
      'row_lineage_run_unknown',
      `${target.label}: row lineage has run ${JSON.stringify(rowLineage.runId)}`,
      { epoch },
    );
  }
  if (lineage.runId !== rowLineage.runId) {
    return result(
      'lineage_run_mismatch',
      `${target.label}: row lineage from run ${rowLineage.runId}, column lineage from run ${lineage.runId}`,
      { epoch },
    );
  }

  return matchAcrossRows(
    cell,
    schema,
    target,
    lineage,
    rowLineages,
    sources,
    result,
  );
}

/**
 * The cell against each source row its column lineage reaches (ISS-3064). A record built from
 * several source rows, such as a Whatcom service from its Airtable Resource and its Service,
 * answers each field from the row whose table that field's lineage names. Rows are tried in the
 * order the lineage first names their tables, which is COALESCE order, and the first row with a
 * matching column answers. With no match anywhere, the first row's refusal stands. A record
 * with one row, or whose rows the lineage does not name, is answered from its newest row as
 * before.
 */
async function matchAcrossRows(
  cell: ProvenanceCell,
  schema: string,
  target: Target,
  lineage: ColumnLineage,
  rows: RowLineage[],
  sources: EvaluatorSources,
  result: (
    reason: RefusalReason,
    detail: string,
    more?: Partial<Pick<CellResult, 'epoch' | 'explanation'>>,
  ) => CellResult,
): Promise<CellResult> {
  const firstNamed = (row: RowLineage) =>
    lineage.inputFields.findIndex(
      (f) =>
        !isWholeTable(f) &&
        !!f.name &&
        tableName(f.name) === tableName(row.sourceTableId),
    );
  const reached = rows
    .filter((row) => firstNamed(row) >= 0)
    .sort((a, b) => firstNamed(a) - firstNamed(b));
  if (reached.length <= 1) {
    return matchCandidates(
      cell,
      schema,
      target,
      lineage,
      reached[0] ?? rows[0],
      sources,
      result,
    );
  }
  let first: CellResult | null = null;
  for (const row of reached) {
    const answer = await matchCandidates(
      cell,
      schema,
      target,
      lineage,
      row,
      sources,
      result,
    );
    // A matched column decides, eligible or (for a transformed column) refused.
    if (answer.eligibility.eligible || answer.explanation?.matchedColumn) {
      return answer;
    }
    first ??= answer;
  }
  return first!;
}

async function translate(
  search: SearchIds,
  entityType: string,
  id: string,
): Promise<string | null> {
  switch (entityType.toLowerCase()) {
    case 'service':
      return search.serviceStagingId(id);
    case 'organization':
      return search.organizationStagingId(id);
    default:
      return null;
  }
}

async function resolveTarget(
  cell: ProvenanceCell,
  schema: string,
  sources: EvaluatorSources,
): Promise<Target | { reason: RefusalReason; detail: string }> {
  if (cell.path) {
    // A path inside an object column of the entity's app model (shared fixture, nested case).
    const model = `app_${cell.entityType.toLowerCase()}_full`;
    const top = cell.field.toUpperCase();
    const keys = cell.path.split('.').slice(1);
    return {
      recordTable: identifier(model),
      nested: true,
      label: `${schema}.${model.toUpperCase()}.${cell.path}`,
      current: async (row) => {
        let value: unknown = row[top]?.value ?? null;
        for (const key of keys) {
          value =
            value && typeof value === 'object'
              ? ((value as Record<string, unknown>)[key] ?? null)
              : null;
        }
        return jsonValue(value);
      },
      lineage: () =>
        nestedLineage(sources.events, schema, model, top, cell.path!),
    };
  }

  const binding = await semanticBinding(
    sources.events,
    schema,
    cell.entityType,
    cell.field,
  );
  if (!binding) {
    return { reason: 'no_binding', detail: `${cell.entityType}.${cell.field}` };
  }
  const model = binding.hsds_model;
  const column = binding.hsds_field;
  if (isStageModel(model)) {
    return {
      reason: 'binding_ends_at_stage_model',
      detail: `${cell.entityType}.${cell.field} -> ${model}`,
    };
  }
  const label = `${schema}.${model.toUpperCase()}.${column}`;
  if (binding.resolution_strategy === 'translation_binding') {
    const bridge = binding.row_bridge_model;
    if (!bridge) {
      return {
        reason: 'binding_missing_row_bridge',
        detail: `${cell.entityType}.${cell.field}`,
      };
    }
    return {
      recordTable: identifier(bridge),
      nested: false,
      label,
      current: async (_row, recordId) => {
        const translation = await sources.warehouse.translationRow(
          schema,
          identifier(model),
          identifier(`${bridge}_id`),
          recordId,
          DISPLAY_LOCALE,
        );
        return (
          translation?.[column.toUpperCase()] ?? { type: 'TEXT', value: null }
        );
      },
      lineage: () => columnLineage(sources.events, schema, model, column),
    };
  }
  return {
    recordTable: identifier(model),
    nested: false,
    label,
    current: async (row) =>
      row[column.toUpperCase()] ?? { type: 'TEXT', value: null },
    lineage: () => columnLineage(sources.events, schema, model, column),
  };
}

const isWholeTable = (f: InputField) =>
  f.field === '*' || f.field === '' || f.field == null;

async function matchCandidates(
  cell: ProvenanceCell,
  schema: string,
  target: Target,
  lineage: ColumnLineage,
  rowLineage: RowLineage,
  sources: EvaluatorSources,
  result: (
    reason: RefusalReason,
    detail: string,
    more?: Partial<Pick<CellResult, 'epoch' | 'explanation'>>,
  ) => CellResult,
): Promise<CellResult> {
  const epoch = rowLineage.runId;
  const sourceTable = tableName(rowLineage.sourceTableId);
  const fields = lineage.inputFields;

  if (fields.some((f) => !f.name)) {
    return result('lineage_table_unknown', target.label, { epoch });
  }
  const onRow = fields.filter(
    (f) => !isWholeTable(f) && tableName(f.name!) === sourceTable,
  );
  const wholeTables = [
    ...new Set(fields.filter(isWholeTable).map((f) => String(f.name))),
  ].sort();
  const tableGrain = () =>
    result('table_grain_only', `${target.label}: ${wholeTables.join(', ')}`, {
      epoch,
      explanation: explanationOf(rowLineage, [], null, lineage),
    });

  if (onRow.length === 0) {
    if (target.nested && wholeTables.length > 0) return tableGrain();
    const named = [
      ...new Set(fields.map((f) => tableName(String(f.name)))),
    ].sort();
    return result(
      'lineage_table_mismatch',
      `${target.label}: row is ${sourceTable}, columns are ${named.join(', ')}`,
      { epoch },
    );
  }

  // The source table must be the writer's own (its schema is the writer's schema).
  const source = parseFqn(rowLineage.sourceTableId);
  if (source.schema !== identifier(schema)) {
    return result(
      'lineage_table_mismatch',
      `${target.label}: row lineage names ${rowLineage.sourceTableId}, outside ${schema}`,
      { epoch },
    );
  }
  const sourceFqn = `${source.database}.${source.schema}.${source.table}`;
  const tableColumns = await sources.warehouse.sourceColumns(sourceFqn);
  // Stored lineage can name a column the source table does not have (dbt variables such as
  // tenant_id credited to the FROM table, found on DuPage 2026-12-12). Reading it would be a
  // Snowflake error, so a 503; it is a fact about the lineage, so it refuses instead.
  const known = new Set(tableColumns.map((c) => c.toUpperCase()));
  const present = onRow.filter((f) => known.has(String(f.field).toUpperCase()));
  if (present.length === 0) {
    return result(
      'lineage_table_mismatch',
      `${target.label}: lineage names ${onRow.map((f) => f.field).join(', ')}, which ${sourceFqn} does not have`,
      { epoch },
    );
  }
  const columns = present.map((f) => identifier(String(f.field)));
  const keyColumn = pickKeyColumn(source.table, tableColumns);
  const raw = keyColumn
    ? await sources.warehouse.sourceRow(
        sourceFqn,
        keyColumn,
        rowLineage.sourceRecordId,
        columns,
      )
    : null;
  if (!raw) {
    return result(
      'source_row_missing',
      keyColumn
        ? `${sourceFqn} has no row ${rowLineage.sourceRecordId}`
        : `${sourceFqn}: no known key column`,
      { epoch },
    );
  }

  const candidates: Candidate[] = columns.map((column) => ({
    column,
    rawValue: asText(raw[column] ?? { type: 'TEXT', value: null }),
  }));
  // First match wins, in the lineage's order (COALESCE order).
  const matchIndex = columns.findIndex((column) =>
    valuesMatch(raw[column] ?? { type: 'TEXT', value: null }, cell.shownValue),
  );
  const explanation = explanationOf(
    rowLineage,
    candidates,
    matchIndex >= 0 ? columns[matchIndex] : null,
    lineage,
  );

  if (
    matchIndex >= 0
      ? isTransformed(present[matchIndex])
      : present.some(isTransformed)
  ) {
    return result('transformed_field', target.label, { epoch, explanation });
  }
  if (matchIndex < 0) {
    if (target.nested && wholeTables.length > 0) return tableGrain();
    return result('no_candidate_matches', `${target.label} on ${sourceFqn}`, {
      epoch,
      explanation,
    });
  }
  return {
    key: cell.key,
    epoch,
    contributor: null,
    explanation,
    eligibility: {
      eligible: true,
      target: {
        table: rowLineage.sourceTableId,
        recordId: rowLineage.sourceRecordId,
        column: columns[matchIndex],
      },
    },
  };
}

function explanationOf(
  rowLineage: RowLineage,
  candidates: Candidate[],
  matchedColumn: string | null,
  lineage: ColumnLineage,
): Explanation {
  return {
    sourceTable: rowLineage.sourceTableId,
    sourceRecordId: rowLineage.sourceRecordId,
    candidates,
    matchedColumn,
    transformation: lineage.transformation || null,
  };
}
