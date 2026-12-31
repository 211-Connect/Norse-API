import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';

import {
  browserEventClassFor,
  BrowserEventClass,
} from '../../contract/contract-class';
import { contractErrors } from '../../contract/contract-errors';
import { logAnalyticsEvent } from '../events/analytics-event-log';
import type { GeocodedPlace } from '../events/search-event.types';
import { SearchPlaceService } from '../events/search-place.service';
import { AnalyticsEventQueue } from '../queue/analytics-event-queue.service';
import { SearchCacheHitInputDto } from './dto/search-cache-hit-input.dto';
import { UserCoordinatesInputDto } from './dto/user-coordinates-input.dto';
import { VisitLinkInputDto } from './dto/visit-link-input.dto';
import { VisitorHashService } from './visitor-hash.service';

/** Runs work after the response (`afterResponse` in the controller). */
export type RunAfterResponse = (task: () => Promise<void>) => void;

/** An event that passed its input class, ready to be resolved and queued. */
type CheckedEvent =
  | { kind: 'cache_hit'; input: SearchCacheHitInputDto }
  | {
      kind: 'browser';
      event: Record<string, unknown>;
      userCoordinates: number[] | null | undefined;
    }
  /** Already in its stored shape: the raw visitorId is gone. */
  | { kind: 'visit_link'; event: Record<string, unknown> };

/**
 * The browser events Norse sends in their stored shape: every one but visit_link, whose raw visitorId is
 * checked with VisitLinkInputDto and replaced by its HMAC (`checkVisitLink`).
 */
function browserInputClassFor(
  payload: Record<string, unknown>,
): BrowserEventClass | null {
  return payload.event === 'visit_link' ? null : browserEventClassFor(payload);
}

/**
 * Checks a batch of events from Norse (POST /analytics/v2/events) against
 * their input classes, then records it after the response. All or nothing:
 * one event for another tenant fails the batch with 403, one that breaks its
 * input class with 400. A cache-hit search is stored as Norse sent it, with
 * `place` resolved from its raw place input; a browser event as Norse sent it,
 * with `userPlace` resolved from `userCoordinates`.
 */
/** What ingest() answers with its 202: the problems of the events it left out. */
export type IngestResult = { rejected: string[] };

@Injectable()
export class AnalyticsIngestService {
  private readonly logger = new Logger(AnalyticsIngestService.name);

  constructor(
    private readonly places: SearchPlaceService,
    private readonly queue: AnalyticsEventQueue,
    private readonly visitorHash: VisitorHashService,
  ) {}

  /**
   * Checks every event and queues the ones that pass, after the response. An event that breaks its
   * contract is left out, not the batch: one bad browser event would otherwise lose up to 49 good ones.
   * Throws 400 only when no event passes, and 403 for the whole batch when one is for another tenant.
   * Returns the left-out events' problems (`events[i].field: message`, never values).
   */
  ingest(
    tenantId: string,
    consumerId: string | null,
    events: Record<string, unknown>[],
    runAfter: RunAfterResponse = (task) => void task(),
  ): IngestResult {
    const otherTenant = events.flatMap((event, i) =>
      typeof event.tenantId === 'string' &&
      event.tenantId.toLowerCase() !== tenantId.toLowerCase()
        ? [`events[${i}].tenantId: not the x-tenant-id tenant`]
        : [],
    );
    if (otherTenant.length > 0) {
      throw new ForbiddenException(otherTenant);
    }

    // Server-owned fields: when the event reached Norse-API, and who sent it.
    // A tenantId that passed the check above takes the header's value, as in
    // the events Norse-API makes itself; a missing or non-string one fails the contract.
    const ts = new Date().toISOString();
    const checked: CheckedEvent[] = [];
    const errors: string[] = [];
    events.forEach((event, i) => {
      const payload = {
        ...event,
        ...(typeof event.tenantId === 'string' && { tenantId }),
        ts,
        consumerId,
      };
      const own = this.check(payload);
      // A visit_link while no HMAC key is configured: off by configuration, not a broken event.
      if ('skipped' in own) return;
      if ('errors' in own) {
        errors.push(...own.errors.map((error) => `events[${i}].${error}`));
        return;
      }
      checked.push(own.checked);
    });
    if (checked.length === 0 && errors.length > 0) {
      throw new BadRequestException(errors);
    }
    if (errors.length > 0) {
      this.logger.warn(
        `Analytics events left out: ${events.length - checked.length} of ${events.length} broke their contract: ${errors.slice(0, 10).join('; ')}`,
      );
    }

    // One task for the batch, one event at a time: a listener per event would
    // pass Node's 10-listener warning on the response at 11 events, and start
    // up to 50 geocoding lookups at once. The events of one batch usually share
    // a visitor, so each visitor point is geocoded once per batch.
    runAfter(async () => {
      const userPlaces = new Map<string, Promise<GeocodedPlace | null>>();
      for (const item of checked) {
        if (item.kind === 'cache_hit') {
          await this.recordCacheHit(item.input);
        } else if (item.kind === 'visit_link') {
          this.recordVisitLink(item.event);
        } else {
          await this.recordBrowserEvent(item, userPlaces);
        }
      }
    });
    return { rejected: errors };
  }

  /** The event checked against its input class, or the violations. */
  private check(
    payload: Record<string, unknown>,
  ): { checked: CheckedEvent } | { errors: string[] } | { skipped: true } {
    // PostgreSQL text cannot hold a NUL; one would fail the writer's whole job.
    const nul = nulPaths(payload);
    if (nul.length > 0) {
      return { errors: nul.map((path) => `${path}: contains a NUL character`) };
    }
    if (payload.event === 'search' && payload.servedFrom === 'norse_cache') {
      const errors = contractErrors(SearchCacheHitInputDto, payload);
      return errors.length > 0
        ? { errors }
        : {
            checked: {
              kind: 'cache_hit',
              input: payload as unknown as SearchCacheHitInputDto,
            },
          };
    }
    if (payload.event === 'visit_link') {
      return this.checkVisitLink(payload);
    }
    const cls = browserInputClassFor(payload);
    if (!cls) {
      return {
        errors: [
          'event: not accepted here (a cache-hit search or a browser event)',
        ],
      };
    }
    // Norse sends the visitor's location; Norse-API resolves and stores the place.
    const { userCoordinates, ...event } = payload;
    const errors = [
      ...('userPlace' in event
        ? ['userPlace: set by Norse-API from userCoordinates']
        : []),
      ...contractErrors(UserCoordinatesInputDto, { userCoordinates }),
      ...contractErrors(cls, event),
    ];
    return errors.length > 0
      ? { errors }
      : {
          checked: {
            kind: 'browser',
            event,
            userCoordinates: userCoordinates as number[] | null | undefined,
          },
        };
  }

  /**
   * A visit_link checked against VisitLinkInputDto, in its stored shape: `visitorId` replaced by
   * `visitorHash` and `keyVersion`, so the raw id is never logged or queued. Skipped without a word while no
   * HMAC key is configured (VisitorHashService warned once at start). `userCoordinates` is dropped: a visit
   * link has no place.
   */
  private checkVisitLink(
    payload: Record<string, unknown>,
  ): { checked: CheckedEvent } | { errors: string[] } | { skipped: true } {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { userCoordinates, ...input } = payload;
    const errors = contractErrors(VisitLinkInputDto, input);
    if (errors.length > 0) return { errors };
    const { visitorId, ...event } = input;
    const hashed = this.visitorHash.hash(visitorId as string);
    if (!hashed) return { skipped: true };
    return { checked: { kind: 'visit_link', event: { ...event, ...hashed } } };
  }

  /**
   * Stores a cache-hit search with `place` resolved from the raw input by the
   * same SearchPlaceService.place() as the original search, so both rows get
   * the same place, and `userPlace` from the visitor's location by the same
   * SearchPlaceService.userPlace() as a Norse-API search (neither throws: a
   * failed or slow lookup gives null). The raw values are never queued. Never
   * throws.
   */
  private async recordCacheHit({
    coordinates,
    region,
    distance,
    userCoordinates,
    ...event
  }: SearchCacheHitInputDto): Promise<void> {
    try {
      const userPoint = visitorPoint(userCoordinates);
      const [place, userPlace] = await Promise.all([
        // `distance` left out is 0, as GET /search reads it.
        this.places.place({
          coords: coordinates,
          region,
          distance: distance ?? 0,
        }),
        userPoint ? this.places.userPlace(userPoint) : null,
      ]);
      const stored = { ...event, userPlace, place };
      logAnalyticsEvent(this.logger, stored);
      this.queue.enqueue(stored);
    } catch (error) {
      this.logger.warn(
        `[analytics-event] cache-hit search event failed: ${String(error)}`,
      );
    }
  }

  /** Stores a visit_link, already hashed. Never throws. */
  private recordVisitLink(event: Record<string, unknown>): void {
    try {
      logAnalyticsEvent(this.logger, event);
      this.queue.enqueue(event);
    } catch (error) {
      this.logger.warn(`[analytics-event] visit_link failed: ${String(error)}`);
    }
  }

  /**
   * Stores a browser event with `userPlace` from the visitor's location, by the
   * same SearchPlaceService.userPlace() as a search (null when none was sent or
   * nothing was found or the lookup failed). `userCoordinates` is never
   * queued. Never throws.
   */
  private async recordBrowserEvent(
    { event, userCoordinates }: Extract<CheckedEvent, { kind: 'browser' }>,
    userPlaces: Map<string, Promise<GeocodedPlace | null>>,
  ): Promise<void> {
    try {
      const userPoint = visitorPoint(userCoordinates);
      let userPlace: GeocodedPlace | null = null;
      if (userPoint) {
        const key = userPoint.join(',');
        if (!userPlaces.has(key)) {
          // userPlace() gives null on a failed lookup; should it throw, the event still goes.
          userPlaces.set(
            key,
            this.places.userPlace(userPoint).catch(() => null),
          );
        }
        userPlace = await userPlaces.get(key);
      }
      const stored = { ...event, userPlace };
      logAnalyticsEvent(this.logger, stored);
      this.queue.enqueue(stored);
    } catch (error) {
      this.logger.warn(
        `[analytics-event] browser event failed: ${String(error)}`,
      );
    }
  }
}

/**
 * The visitor's `[longitude, latitude]` rounded to 2 decimals (about 1 km), as
 * Norse-API reads `x-user-coords`; null when left out or off the globe.
 */
function visitorPoint(
  coordinates: number[] | null | undefined,
): [number, number] | null {
  if (!coordinates) return null;
  const [lng, lat] = coordinates;
  if (Math.abs(lng) > 180 || Math.abs(lat) > 90) return null;
  const round = (value: number) => Math.round(value * 100) / 100;
  return [round(lng), round(lat)];
}

/** Paths of the strings in `value` that hold a NUL character (U+0000), at any depth. */
function nulPaths(value: unknown, path = ''): string[] {
  if (typeof value === 'string') {
    return value.includes('\u0000') ? [path] : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, i) => nulPaths(item, `${path}[${i}]`));
  }
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) =>
      nulPaths(item, path ? `${path}.${key}` : key),
    );
  }
  return [];
}
