import { createHmac } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Shortest key: 32 bytes, as `openssl rand -hex 32` makes it. */
const KEY_MIN_BYTES = 32;
/** Highest key version: the `key_version` column is smallint. */
const KEY_VERSION_MAX = 32767;

/** Bound into every hash, so a key used for something else one day could never give the same values. */
export const HASH_CONTEXT = 'visit_link:v1:';

export type VisitorHmacKey = { version: number; key: Buffer };

/**
 * The HMAC key from `ANALYTICS_VISITOR_HMAC_KEY` (`<version>:<hex>`), or why there is none. The version is
 * stored next to every hash, so reports can tell hashes of different keys apart. Pure.
 */
export function parseVisitorHmacKey(
  value: string | undefined,
): { key: VisitorHmacKey } | { error: string } {
  if (!value?.trim()) return { error: 'ANALYTICS_VISITOR_HMAC_KEY is not set' };
  const match = /^\s*(\d+)\s*:\s*([0-9a-fA-F]+)\s*$/.exec(value);
  if (!match) {
    return {
      error: 'ANALYTICS_VISITOR_HMAC_KEY must be <version>:<hex key>',
    };
  }
  const version = Number(match[1]);
  if (version < 1 || version > KEY_VERSION_MAX) {
    return {
      error: `ANALYTICS_VISITOR_HMAC_KEY: the version must be 1 to ${KEY_VERSION_MAX}`,
    };
  }
  if (match[2].length % 2 !== 0 || match[2].length < KEY_MIN_BYTES * 2) {
    return {
      error: `ANALYTICS_VISITOR_HMAC_KEY: the key must be at least ${KEY_MIN_BYTES} bytes of hex`,
    };
  }
  return { key: { version, key: Buffer.from(match[2], 'hex') } };
}

/**
 * Turns the page's raw `visitorId` into the `visitorHash` stored by `visit_link` (ISS-3178):
 * `HMAC-SHA256(key, 'visit_link:v1:' + lower-case visitorId)` in hex, with the key's version. The key is known only to
 * Norse-API, so neither the database nor the browser alone can link a hash to a device; replacing the key
 * makes the hashes of the old one unlinkable (docs/analytics-event-contract.md, "visit_link").
 */
@Injectable()
export class VisitorHashService {
  private readonly logger = new Logger(VisitorHashService.name);
  private readonly key: VisitorHmacKey | null;

  constructor(config: ConfigService) {
    const result = parseVisitorHmacKey(
      config.get<string>('analytics.visitorHmacKey'),
    );
    if ('error' in result) {
      // Not fatal: without a key visit_link is left out and every other event still goes.
      this.logger.warn(`visit_link is off: ${result.error}`);
      this.key = null;
    } else {
      this.key = result.key;
    }
  }

  /** The hash and key version of a visitorId, or null when no key is configured. */
  hash(visitorId: string): { visitorHash: string; keyVersion: number } | null {
    if (!this.key) return null;
    return {
      visitorHash: createHmac('sha256', this.key.key)
        .update(`${HASH_CONTEXT}${visitorId.toLowerCase()}`)
        .digest('hex'),
      keyVersion: this.key.version,
    };
  }
}
