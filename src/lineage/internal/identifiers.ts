/**
 * Every name that reaches SQL passes through here (ADR 0039 decision 5). Callers never send a
 * schema or table; names come from the writer registry and from stored lineage, and are still
 * checked, because a stored name is data.
 */

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_$]{0,254}$/;

export class UnsafeIdentifierError extends Error {}

/** The name, upper-cased, or an error when it is not a plain Snowflake identifier. */
export function identifier(name: string): string {
  if (!IDENTIFIER.test(name)) {
    throw new UnsafeIdentifierError(
      `not a plain identifier: ${JSON.stringify(name)}`,
    );
  }
  return name.toUpperCase();
}

/** `DATABASE.SCHEMA.TABLE`, each part checked, upper case. */
export function fqn(...parts: string[]): string {
  return parts.map(identifier).join('.');
}

/** A stored three-part name (e.g. PROV_RECORD_LINEAGE.SOURCE_TABLE_ID), split and checked. */
export function parseFqn(stored: string): {
  database: string;
  schema: string;
  table: string;
} {
  const parts = stored.split('.');
  if (parts.length !== 3) {
    throw new UnsafeIdentifierError(
      `not a three-part name: ${JSON.stringify(stored)}`,
    );
  }
  const [database, schema, table] = parts.map(identifier);
  return { database, schema, table };
}

/** The last part of a dotted name, upper case. */
export function tableName(dotted: string): string {
  return dotted.split('.').pop()!.toUpperCase();
}
