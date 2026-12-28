import type { Request } from 'express';
import { isUUID } from 'class-validator';

import {
  AnalyticsSurface,
  BOT_VERDICTS,
  BotVerdict,
  HOST_MAX_LENGTH,
  ID_MAX_LENGTH,
  NORSE_SURFACES,
  REFINEMENT_TYPES,
  RefinementType,
  RESOURCE_ENTRIES,
  ResourceEntry,
  UTM_SOURCE_MAX_LENGTH,
} from '../../contract/analytics-event.constants';

/**
 * Context for the analytics events (ISS-2921): who called, and what only Norse
 * knows about the visit. Read once per request by AnalyticsContextMiddleware
 * into `req.analyticsContext`; the search and resource_fetch events take their
 * fields from there. See docs/analytics-context-headers.md.
 */

/** Set by the Envoy gateway from the API key's metadata; Envoy drops a client-sent one. */
export const GATEWAY_CONSUMER_HEADER = 'x-connect211-consumer';
/** The consumer of Norse's own key: the only caller whose Norse headers are trusted. */
export const NORSE_WEB_CONSUMER = 'norse-web';

/** Sent by Norse only; ignored for every other caller. */
export const NORSE_CONTEXT_HEADERS = {
  sessionId: 'x-session-id',
  surface: 'x-surface',
  widgetId: 'x-widget-id',
  websiteId: 'x-website-id',
  utmSource: 'x-utm-source',
  referrerHost: 'x-referrer-host',
  botVerdict: 'x-bot-verdict',
  userCoords: 'x-user-coords',
  entry: 'x-entry',
} as const;

/** Sent by Norse (from the nav-from cookie) or by a partner app; read from any caller. */
export const NAVIGATION_HEADERS = {
  searchId: 'x-search-id',
  rank: 'x-rank',
  parentRequestId: 'x-parent-request-id',
  refinementType: 'x-refinement-type',
} as const;

/** Only digits and dots: an IPv4 address (or a malformed one), not a site name. */
const IPV4 = /^[\d.]+$/;
/** NUL: a Postgres text column refuses it. Other control characters are kept. */
const NUL = /\u0000/;
/** Highest x-rank: Postgres int4. */
export const RANK_MAX = 2_147_483_647;

/**
 * A lower-case hostname: labels of letters, digits, hyphens and underscores
 * (browsers accept `_`, so a Referer can carry one), no port, no IP literal.
 * Length: HOST_MAX_LENGTH.
 */
const HOSTNAME =
  /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?)*$/;

export interface AnalyticsRequestContext {
  /** x-connect211-consumer; null when the gateway set none. */
  consumerId: string | null;
  /** Whether the Norse headers were read: the caller is norse-web (or the dev switch is on). */
  trusted: boolean;
  /** website or widget from Norse (website when missing or unknown); api for any other caller. */
  surface: AnalyticsSurface;
  /** The tenant's widget the visitor came from. Decoded from its percent-encoding. */
  widgetId: string | null;
  sessionId: string | null;
  websiteId: string | null;
  /** Decoded from its percent-encoding. */
  utmSource: string | null;
  referrerHost: string | null;
  botVerdict: BotVerdict | null;
  /**
   * Where the visitor is, `[longitude, latitude]` rounded to 2 decimals (about
   * 1 km): only for the userPlace lookup, never stored as such.
   */
  userCoords: [number, number] | null;
  /** How the visitor reached the listing, on GET /resource/:id; null for other callers. */
  entry: ResourceEntry | null;
  searchId: string | null;
  rank: number | null;
  parentRequestId: string | null;
  refinementType: RefinementType | null;
}

export interface ReadAnalyticsContextResult {
  context: AnalyticsRequestContext;
  /** Headers that were sent but failed their check and became null. */
  invalid: string[];
}

/**
 * Reads the analytics context of a request. Never throws and never rejects the
 * request: a header that fails its check is stored as null and listed in
 * `invalid`.
 *
 * @param trustWithoutGateway dev only (ANALYTICS_TRUST_CONTEXT_HEADERS): read
 *   Norse's headers from any caller, for environments without the gateway.
 */
export function readAnalyticsContext(
  req: Pick<Request, 'get'>,
  trustWithoutGateway = false,
): ReadAnalyticsContextResult {
  const invalid: string[] = [];
  const read = <T>(
    name: string,
    parse: (raw: string) => T | null,
  ): T | null => {
    const raw = header(req, name);
    if (raw === null) {
      return null;
    }
    const value = parse(raw);
    if (value === null) {
      invalid.push(name);
    }
    return value;
  };

  const consumerId = read(GATEWAY_CONSUMER_HEADER, parseOpaqueId);
  const trusted = consumerId === NORSE_WEB_CONSUMER || trustWithoutGateway;
  const fromNorse = <T>(
    name: string,
    parse: (raw: string) => T | null,
  ): T | null => (trusted ? read(name, parse) : null);

  const context: AnalyticsRequestContext = {
    consumerId,
    trusted,
    surface: trusted
      ? (fromNorse(NORSE_CONTEXT_HEADERS.surface, parseOneOf(NORSE_SURFACES)) ??
        'website')
      : 'api',
    widgetId: fromNorse(
      NORSE_CONTEXT_HEADERS.widgetId,
      parseEncodedText(ID_MAX_LENGTH),
    ),
    sessionId: fromNorse(NORSE_CONTEXT_HEADERS.sessionId, parseOpaqueId),
    websiteId: fromNorse(NORSE_CONTEXT_HEADERS.websiteId, (raw) =>
      isUUID(raw) ? raw.toLowerCase() : null,
    ),
    utmSource: fromNorse(
      NORSE_CONTEXT_HEADERS.utmSource,
      parseEncodedText(UTM_SOURCE_MAX_LENGTH),
    ),
    referrerHost: fromNorse(NORSE_CONTEXT_HEADERS.referrerHost, parseHostname),
    botVerdict: fromNorse(
      NORSE_CONTEXT_HEADERS.botVerdict,
      parseOneOf(BOT_VERDICTS),
    ),
    userCoords: fromNorse(NORSE_CONTEXT_HEADERS.userCoords, parseUserCoords),
    entry: fromNorse(NORSE_CONTEXT_HEADERS.entry, parseOneOf(RESOURCE_ENTRIES)),
    searchId: read(NAVIGATION_HEADERS.searchId, parseUuidV7),
    rank: read(NAVIGATION_HEADERS.rank, parseRank),
    parentRequestId: read(NAVIGATION_HEADERS.parentRequestId, parseUuidV7),
    refinementType: read(
      NAVIGATION_HEADERS.refinementType,
      parseOneOf(REFINEMENT_TYPES),
    ),
  };
  return { context, invalid };
}

/** The trimmed value, or null when missing or empty. */
function header(req: Pick<Request, 'get'>, name: string): string | null {
  const raw = req.get(name);
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

/** `"longitude,latitude"` as plain decimals in range, rounded to 2 decimals. */
const COORDS = /^(-?\d{1,3}(?:\.\d+)?),(-?\d{1,2}(?:\.\d+)?)$/;

function parseUserCoords(raw: string): [number, number] | null {
  const match = COORDS.exec(raw);
  if (!match) {
    return null;
  }
  const [lng, lat] = [Number(match[1]), Number(match[2])];
  if (Math.abs(lng) > 180 || Math.abs(lat) > 90) {
    return null;
  }
  const round = (value: number) => Math.round(value * 100) / 100;
  return [round(lng), round(lat)];
}

function parseOpaqueId(raw: string): string | null {
  return raw.length <= ID_MAX_LENGTH ? raw : null;
}

function parseUuidV7(raw: string): string | null {
  return isUUID(raw, '7') ? raw.toLowerCase() : null;
}

function parseOneOf<T extends string>(values: readonly T[]) {
  return (raw: string): T | null =>
    (values as readonly string[]).includes(raw) ? (raw as T) : null;
}

function parseRank(raw: string): number | null {
  if (!/^\d{1,10}$/.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return value >= 1 && value <= RANK_MAX ? value : null;
}

/** Free text Norse always percent-encodes; a value that fails to decode is null. */
function parseEncodedText(maxLength: number) {
  return (raw: string): string | null => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw).trim();
    } catch {
      return null;
    }
    return decoded && decoded.length <= maxLength && !NUL.test(decoded)
      ? decoded
      : null;
  };
}

function parseHostname(raw: string): string | null {
  const value = raw.toLowerCase();
  return value.length <= HOST_MAX_LENGTH &&
    HOSTNAME.test(value) &&
    !IPV4.test(value)
    ? value
    : null;
}
