/**
 * The Value Provenance contract (ADR 0039 decision 12, ISS-2993). Terms are defined in
 * architecture-docs CONTEXT.md under "Lineage resolution".
 */

/** Why a cell is not eligible for write-back. Never a guess (ADR 0031, 0039). */
export const REFUSAL_REASONS = [
  // From dagster lib/provenance/resolver.py
  'stale_row_lineage',
  'no_row_lineage',
  'no_column_lineage',
  'lineage_table_unknown',
  'lineage_table_mismatch',
  'lineage_run_mismatch',
  'row_lineage_run_unknown',
  'source_row_missing',
  'no_candidate_matches',
  'no_binding',
  'binding_ends_at_stage_model',
  'binding_missing_row_bridge',
  // New in the contract
  'transformed_field',
  'value_superseded',
  'table_grain_only',
  'record_not_found',
  'id_not_translated',
] as const;

export type RefusalReason = (typeof REFUSAL_REASONS)[number];

/**
 * Refusals a writer run in progress can cause. A caller re-asks once the epoch moves;
 * seen again under a new epoch, the refusal is final for that epoch.
 */
export const SETTLING_REASONS: ReadonlySet<RefusalReason> = new Set([
  'lineage_run_mismatch',
  'stale_row_lineage',
  'record_not_found',
  'no_row_lineage',
  'source_row_missing',
]);

export type IdSpace = 'staging' | 'search';

export interface ProvenanceCell {
  key: string;
  resourceWriterId: string;
  entityType: string;
  record: { space: IdSpace; id: string };
  /** An upper-case app field, e.g. APPLICATION_PROCESS. */
  field: string;
  /** A path inside an object field, e.g. ORGANIZATION.NAME. */
  path?: string | null;
  /** The text the person saw; null when it was empty. */
  shownValue: string | null;
}

export interface Candidate {
  column: string;
  /** The raw value in the comparison's text form (see value-text.ts). */
  rawValue: string | null;
}

export interface Explanation {
  sourceTable: string;
  sourceRecordId: string;
  candidates: Candidate[];
  matchedColumn: string | null;
  transformation: string | null;
}

export interface Refusal {
  reason: RefusalReason;
  detail: string;
  settles: boolean;
}

export type Eligibility =
  | {
      eligible: true;
      target: { table: string; recordId: string; column: string };
    }
  | { eligible: false; refusal: Refusal };

export interface CellResult {
  key: string;
  /** The writer run whose row lineage answered; null before row lineage was read. */
  epoch: string | null;
  /** The contributing data owner recorded on the row, when it records one. */
  contributor: string | null;
  explanation: Explanation | null;
  eligibility: Eligibility;
}

export function refusal(reason: RefusalReason, detail: string): Refusal {
  return { reason, detail, settles: SETTLING_REASONS.has(reason) };
}
