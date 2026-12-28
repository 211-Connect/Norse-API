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
 * The active HMAC key from `ANALYTICS_VISITOR_HMAC_KEYS` (`<version>:<hex>` pairs, comma-separated) and
 * `ANALYTICS_VISITOR_HMAC_KEY_VERSION`, or why there is none. Pure.
 */
export function activeVisitorHmacKey(
  keys: string | undefined,
  activeVersion: string | undefined,
): { key: VisitorHmacKey } | { error: string } {
  if (!keys?.trim()) return { error: 'ANALYTICS_VISITOR_HMAC_KEYS is not set' };
  const byVersion = new Map<number, Buffer>();
  // Empty entries (a trailing comma) are ignored: a pasted secret often ends with one.
  for (const pair of keys.split(',').filter((entry) => entry.trim())) {
    const match = /^\s*(\d+)\s*:\s*([0-9a-fA-F]+)\s*$/.exec(pair);
    if (!match) {
      return {
        error:
          'ANALYTICS_VISITOR_HMAC_KEYS: each entry must be <version>:<hex key>',
      };
    }
    const version = Number(match[1]);
    if (version < 1 || version > KEY_VERSION_MAX) {
      return {
        error: `ANALYTICS_VISITOR_HMAC_KEYS: version ${version} is out of 1 to ${KEY_VERSION_MAX}`,
      };
    }
    if (match[2].length % 2 !== 0 || match[2].length < KEY_MIN_BYTES * 2) {
      return {
        error: `ANALYTICS_VISITOR_HMAC_KEYS: key ${version} must be at least ${KEY_MIN_BYTES} bytes of hex`,
      };
    }
    if (byVersion.has(version)) {
      return {
        error: `ANALYTICS_VISITOR_HMAC_KEYS: version ${version} is listed twice`,
      };
    }
    byVersion.set(version, Buffer.from(match[2], 'hex'));
  }
  const version = Number(activeVersion?.trim());
  if (!Number.isInteger(version) || !byVersion.has(version)) {
    return {
      error:
        'ANALYTICS_VISITOR_HMAC_KEY_VERSION must name a version in ANALYTICS_VISITOR_HMAC_KEYS',
    };
  }
  return { key: { version, key: byVersion.get(version) as Buffer } };
}

/**
 * Turns the page's raw `visitorId` into the `visitorHash` stored by `visit_link` (ISS-3178):
 * `HMAC-SHA256(key, 'visit_link:v1:' + lower-case visitorId)` in hex, with the active key's version. The key is known only to
 * Norse-API, so neither the database nor the browser alone can link a hash to a device; deleting an old key
 * makes its hashes unlinkable (docs/analytics-event-contract.md, "visit_link").
 */
@Injectable()
export class VisitorHashService {
  private readonly logger = new Logger(VisitorHashService.name);
  private readonly active: VisitorHmacKey | null;

  constructor(config: ConfigService) {
    const result = activeVisitorHmacKey(
      config.get<string>('analytics.visitorHmacKeys'),
      config.get<string>('analytics.visitorHmacKeyVersion'),
    );
    if ('error' in result) {
      // Not fatal: without a key visit_link is left out and every other event still goes.
      this.logger.warn(`visit_link is off: ${result.error}`);
      this.active = null;
    } else {
      this.active = result.key;
    }
  }

  /** The hash and key version of a visitorId, or null when no key is configured. */
  hash(visitorId: string): { visitorHash: string; keyVersion: number } | null {
    if (!this.active) return null;
    return {
      visitorHash: createHmac('sha256', this.active.key)
        .update(`${HASH_CONTEXT}${visitorId.toLowerCase()}`)
        .digest('hex'),
      keyVersion: this.active.version,
    };
  }
}
