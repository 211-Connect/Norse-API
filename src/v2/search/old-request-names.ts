import { applyDecorators } from '@nestjs/common';
import { ApiQuery } from '@nestjs/swagger';
import { ParameterBadRequestException } from '../../common/errors/api-error';
import type { V2AnswerNoticeDto } from './answer/answer.dto';

export interface OldRequestName {
  old: string;
  oldValue?: string;
  replacedBy: string[];
  newValue?: string;
  until: string | null;
}

/** Every old request name the API still accepts. `until` stays null until the switch date is agreed. */
export const OLD_REQUEST_NAMES: readonly OldRequestName[] = [
  { old: 'passed_needs', replacedBy: ['not_needed'], until: null },
  {
    old: 'crisis',
    oldValue: 'declined',
    replacedBy: ['crisis'],
    newValue: 'no',
    until: null,
  },
  { old: 'area_match', replacedBy: [], until: null },
  {
    old: 'clarify',
    oldValue: 'auto',
    replacedBy: ['questions'],
    newValue: 'all',
    until: null,
  },
  {
    old: 'clarify',
    oldValue: 'never',
    replacedBy: ['questions'],
    newValue: 'emergency_only',
    until: null,
  },
];

type Query = Record<string, unknown>;

const isQuery = (value: unknown): value is Query =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const sameValue = (a: unknown, b: unknown): boolean =>
  JSON.stringify([a].flat().join(',')) === JSON.stringify([b].flat().join(','));

export const isEmptyValue = (value: unknown): boolean =>
  typeof value === 'string' && value.trim() === '';

const isSent = (query: Query, row: OldRequestName): boolean =>
  row.old in query &&
  !isEmptyValue(query[row.old]) &&
  (row.oldValue === undefined || query[row.old] === row.oldValue);

export function oldNamesSent(query: unknown): OldRequestName[] {
  return isQuery(query)
    ? OLD_REQUEST_NAMES.filter((row) => isSent(query, row))
    : [];
}

function bothNamesError(row: OldRequestName): ParameterBadRequestException {
  const [target] = row.replacedBy;
  const message = `${row.old} and ${target} were both sent with different values; send only ${target}`;
  return new ParameterBadRequestException(message, [
    { parameter: row.old, code: 'conflict', message },
  ]);
}

/** Rewrites the old request names to the new ones, before validation and before the cache key. */
export function translateOldNames(query: unknown): unknown {
  if (!isQuery(query)) return query;
  const out: Query = { ...query };
  for (const row of oldNamesSent(query)) {
    const [target] = row.replacedBy;
    delete out[row.old];
    if (target === undefined) continue;
    if (row.newValue !== undefined) {
      out[target] = row.newValue;
    } else if (!(target in out)) {
      out[target] = query[row.old];
    } else if (!sameValue(out[target], query[row.old])) {
      throw bothNamesError(row);
    }
  }
  return out;
}

const listOf = (names: string[]): string => names.join(' and ');

export function oldNameNotices(rows: OldRequestName[]): V2AnswerNoticeDto[] {
  return rows.map((row) => {
    const label = row.oldValue ? `${row.old}=${row.oldValue}` : row.old;
    const replacement = row.replacedBy.length
      ? `${label} is replaced by ${listOf(
          row.newValue
            ? [`${row.replacedBy[0]}=${row.newValue}`]
            : row.replacedBy,
        )}.`
      : `${label} is ignored.`;
    const ending = row.until
      ? ` It stops working after ${row.until}.`
      : ' It will stop working; the date is not set yet.';
    return {
      code: 'old_parameter',
      parameter: row.old,
      replaced_by: row.replacedBy,
      ...(row.until && { until: row.until }),
      text: `${replacement}${ending}`,
    };
  });
}

/** Documents each old request name as a deprecated query parameter. A value row (`crisis=declined`) has no parameter of its own. */
export const ApiOldRequestNames = () =>
  applyDecorators(
    ...OLD_REQUEST_NAMES.filter(
      (row, i, rows) =>
        !row.replacedBy.includes(row.old) &&
        rows.findIndex((other) => other.old === row.old) === i,
    ).map((row) =>
      ApiQuery({
        name: row.old,
        required: false,
        deprecated: true,
        description: row.replacedBy.length
          ? `Old name of \`${row.replacedBy.join('` and `')}\`. Still accepted: the answer carries an \`old_parameter\` notice.`
          : 'Ignored. Still accepted: the answer carries an `old_parameter` notice.',
      }),
    ),
  );
