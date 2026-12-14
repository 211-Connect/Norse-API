import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';

import {
  AnalyticsEventClass,
  contractClassFor,
} from '../../contract/contract-class';
import { SearchFromCacheEventDto } from '../../contract/dto/search-event.dto';
import {
  contractErrors,
  logAnalyticsEvent,
} from '../events/analytics-event-log';
import { AnalyticsEventQueue } from '../queue/analytics-event-queue.service';

/** Events Norse may send. The others are produced by Norse-API itself. */
const ACCEPTED_CLASSES: readonly AnalyticsEventClass[] = [
  SearchFromCacheEventDto,
];

interface CheckedEvent {
  cls: AnalyticsEventClass;
  payload: Record<string, unknown>;
}

/**
 * Checks a batch of events from Norse (POST /analytics/v2/events) and records
 * it. All or nothing: one event for another tenant fails the batch with 403,
 * one that breaks its contract with 400.
 */
@Injectable()
export class AnalyticsIngestService {
  private readonly logger = new Logger(AnalyticsIngestService.name);

  constructor(private readonly queue: AnalyticsEventQueue) {}

  ingest(
    tenantId: string,
    consumerId: string | null,
    events: Record<string, unknown>[],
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
    const checked: CheckedEvent[] = [];
    const errors: string[] = [];
    events.forEach((event, i) => {
      const payload = {
        ...event,
        ...(typeof event.tenantId === 'string' && { tenantId }),
        ts,
        consumerId,
      };
      const cls = contractClassFor(payload);
      if (!cls || !ACCEPTED_CLASSES.includes(cls)) {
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
      checked.push({ cls, payload });
    });
    if (errors.length > 0) {
      throw new BadRequestException(errors);
    }

    for (const { cls, payload } of checked) {
      logAnalyticsEvent(this.logger, cls, payload);
      this.queue.enqueue(payload);
    }
  }
}
