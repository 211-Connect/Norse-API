import { Injectable, Logger } from '@nestjs/common';
import type { Request } from 'express';

import { ResourceFetchEventDto } from '../../contract/dto/resource-fetch-event.dto';
import {
  ID_MAX_LENGTH,
  type ResourceFetchOutcome,
} from '../../contract/analytics-event.constants';
import { afterResponse } from '../../../common/http/after-response';
import { AnalyticsEventQueue } from '../queue/analytics-event-queue.service';
import { logAnalyticsEvent } from './analytics-event-log';
import { isNorseJob } from './norse-job';

export type SettledResourceFetchOutcome = Exclude<
  ResourceFetchOutcome,
  'error'
>;

/**
 * The `resource_fetch` event of `GET /resource/:id`, recorded by the controller
 * once the lookup has settled with `found` or `not_found` (a failed lookup
 * gives no event, like a failed search). Logged after the response; never
 * fails the request.
 */
@Injectable()
export class ResourceFetchEventService {
  private readonly logger = new Logger(ResourceFetchEventService.name);

  constructor(private readonly queue: AnalyticsEventQueue) {}

  record(
    req: Request,
    serviceAtLocationId: string,
    outcome: SettledResourceFetchOutcome,
  ): void {
    try {
      // A longer id (anything typed into the path) would break the contract.
      if (
        !serviceAtLocationId ||
        serviceAtLocationId.length > ID_MAX_LENGTH ||
        isNorseJob(req)
      ) {
        return;
      }
      const event = this.build(req, serviceAtLocationId, outcome);
      afterResponse(req, () => {
        if (logAnalyticsEvent(this.logger, ResourceFetchEventDto, event)) {
          this.queue.enqueue(event);
        } else {
          this.queue.rejectInvalid();
        }
      });
    } catch (error) {
      this.logger.warn(
        `[analytics-event] resource_fetch event failed: ${String(error)}`,
      );
    }
  }

  private build(
    req: Request,
    serviceAtLocationId: string,
    outcome: SettledResourceFetchOutcome,
  ): Record<string, unknown> {
    const context = req.analyticsContext;
    const requestId = String(req.id);
    const searchId = context?.searchId ?? null;
    return {
      event: 'resource_fetch',
      eventId: requestId,
      eventVersion: 1,
      ts: new Date().toISOString(),
      tenantId: req.tenantId,
      sessionId: context?.sessionId ?? null,
      surface: context?.surface ?? 'api',
      consumerId: context?.consumerId ?? null,
      requestId,
      searchId,
      rank: searchId ? (context?.rank ?? null) : null,
      serviceAtLocationId,
      outcome,
    };
  }
}
