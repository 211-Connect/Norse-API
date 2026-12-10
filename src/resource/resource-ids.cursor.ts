import { BadRequestException } from '@nestjs/common';

/**
 * An opaque, unsigned keyset cursor: the last `serviceAtLocationId` of the
 * previous page, bound to the tenant that issued it. Forging one only moves
 * within the caller's own tenant; replaying it for another tenant is a 400.
 */

const CURSOR_VERSION = 1;

interface CursorPayload {
  v: number;
  t: string;
  a: string;
}

export function encodeResourceIdsCursor(
  tenantId: string,
  after: string,
): string {
  const payload: CursorPayload = { v: CURSOR_VERSION, t: tenantId, a: after };
  return Buffer.from(JSON.stringify(payload)).toString('base64url');
}

/** The id to continue after, or a 400 for a cursor this tenant did not get. */
export function decodeResourceIdsCursor(
  cursor: string,
  tenantId: string,
): string {
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalid();
  }
  if (
    typeof payload !== 'object' ||
    payload === null ||
    (payload as CursorPayload).v !== CURSOR_VERSION ||
    (payload as CursorPayload).t !== tenantId ||
    typeof (payload as CursorPayload).a !== 'string' ||
    (payload as CursorPayload).a === ''
  ) {
    throw invalid();
  }
  return (payload as CursorPayload).a;
}

function invalid() {
  return new BadRequestException(
    'Invalid cursor: it must be a nextCursor returned for this same tenant',
  );
}
