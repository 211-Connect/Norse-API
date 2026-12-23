import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBody,
  ApiExcludeController,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';

import { afterResponse } from '../../../common/http/after-response';
import { NotTenantScoped } from '../../../auth/gateway/gateway-principal';
import {
  AnalyticsIngestService,
  type IngestResult,
} from './analytics-ingest.service';
import { IngestEventsDto } from './dto/ingest-events.dto';
import { NorseWebGuard } from './norse-web.guard';

/**
 * Events Norse-API cannot see itself, posted by Norse (ISS-2926). Not public
 * API, so not in the OpenAPI document. Not tenant-scoped at the gateway: the
 * norse-web key spans tenants; NorseWebGuard stands in, TenantMiddleware
 * requires x-tenant-id and the service checks each event's tenantId against it.
 */
@ApiExcludeController()
@ApiTags('Analytics V2')
@NotTenantScoped()
@UseGuards(NorseWebGuard)
@Controller('analytics/v2/events')
export class AnalyticsIngestController {
  constructor(private readonly ingestService: AnalyticsIngestService) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Record a batch of analytics events from Norse' })
  @ApiHeader({ name: 'x-tenant-id', required: true })
  @ApiBody({ type: IngestEventsDto })
  @ApiResponse({
    status: 202,
    description:
      'The events that keep their contract are recorded; `rejected` lists the problems of the ones left out (`events[i].field: message`).',
  })
  @ApiResponse({
    status: 400,
    description:
      'The batch is malformed, or no event keeps its contract; nothing was recorded.',
  })
  @ApiResponse({
    status: 403,
    description:
      'The caller is not norse-web, or an event is for another tenant.',
  })
  ingest(@Req() req: Request, @Body() body: IngestEventsDto): IngestResult {
    return this.ingestService.ingest(
      req.tenantId,
      req.analyticsContext?.consumerId ?? null,
      body.events,
      // Resolving `place` (geocoding) never holds the 202.
      (task) => afterResponse(req, task),
    );
  }
}
