import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';

import { contractErrors } from '../../contract/contract-errors';
import { logAnalyticsEvent } from '../events/analytics-event-log';
import { SearchPlaceService } from '../events/search-place.service';
import { AnalyticsEventQueue } from '../queue/analytics-event-queue.service';
import { SearchCacheHitInputDto } from './dto/search-cache-hit-input.dto';

/** Runs work after the response (`afterResponse` in the controller). */
export type RunAfterResponse = (task: () => Promise<void>) => void;

/**
 * The input class of an event Norse may send, or null. The other events are
 * produced by Norse-API itself.
 */
function inputClassFor(
  payload: Record<string, unknown>,
): typeof SearchCacheHitInputDto | null {
  return payload.event === 'search' && payload.servedFrom === 'norse_cache'
    ? SearchCacheHitInputDto
    : null;
}

/**
 * Checks a batch of events from Norse (POST /analytics/v2/events) against
 * their input classes, then records it after the response. All or nothing:
 * one event for another tenant fails the batch with 403, one that breaks its
 * input class with 400. A cache-hit search is stored as Norse sent it, with
 * `place` resolved from its raw place input.
 */
@Injectable()
export class AnalyticsIngestService {
  private readonly logger = new Logger(AnalyticsIngestService.name);

  constructor(
    private readonly places: SearchPlaceService,
    private readonly queue: AnalyticsEventQueue,
  ) {}

  ingest(
    tenantId: string,
    consumerId: string | null,
    events: Record<string, unknown>[],
    runAfter: RunAfterResponse = (task) => void task(),
  ): void {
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
    const checked: SearchCacheHitInputDto[] = [];
    const errors: string[] = [];
    events.forEach((event, i) => {
      const payload = {
        ...event,
        ...(typeof event.tenantId === 'string' && { tenantId }),
        ts,
        consumerId,
      };
      const cls = inputClassFor(payload);
      if (!cls) {
        errors.push(
          `events[${i}].event: not accepted here (only search with servedFrom norse_cache)`,
        );
        return;
      }
      const own = contractErrors(cls, payload);
      if (own.length > 0) {
        errors.push(...own.map((error) => `events[${i}].${error}`));
        return;
      }
      checked.push(payload as unknown as SearchCacheHitInputDto);
    });
    if (errors.length > 0) {
      throw new BadRequestException(errors);
    }

    // One task for the batch, one event at a time: a listener per event would
    // pass Node's 10-listener warning on the response at 11 events, and start
    // up to 50 geocoding lookups at once.
    runAfter(async () => {
      for (const input of checked) {
        await this.recordCacheHit(input);
      }
    });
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
