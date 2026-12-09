import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import {
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { Request } from 'express';
import { InternalApiGuard } from 'src/common/guards/internal-api.guard';
import { X_TENANT_ID_HEADER_DESCRIPTION } from 'src/common/swagger/header-descriptions';
import { V1_AND_LEGACY } from '../common/versioning/api-version';
import { ResourceIdsQueryDto } from './dto/resource-ids-query.dto';
import { ResourceIdPageDto } from './dto/resource-ids-response.dto';
import { ResourceIdsService } from './resource-ids.service';

/**
 * Service-to-service listing for Norse's nightly resource sitemap job
 * (ISS-2679). Guarded by the internal API key; every call is scoped to the
 * tenant in `x-tenant-id` (validated by TenantMiddleware). Never on Norse's
 * request path — see docs/resource-id-listing.md.
 */
@ApiTags('Resource Ids (Internal)')
@UseGuards(InternalApiGuard)
@ApiSecurity('x-internal-api-key')
@Controller({ path: 'internal/resources', version: V1_AND_LEGACY })
@ApiHeader({
  name: 'x-tenant-id',
  required: true,
  description: X_TENANT_ID_HEADER_DESCRIPTION,
})
export class ResourceIdsInternalController {
  constructor(private readonly resourceIdsService: ResourceIdsService) {}

  @Get('ids')
  @ApiOperation({
    summary: 'List every resource id of the tenant, for the sitemap',
    description:
      "One page of the tenant's service-at-location ids with when each one's content last changed, in ascending id order. Page with `nextCursor` until it is null.",
  })
  @ApiResponse({ status: 200, type: ResourceIdPageDto })
  @ApiResponse({
    status: 400,
    description: 'Missing or invalid x-tenant-id, cursor or limit',
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid internal API key',
  })
  @ApiResponse({ status: 502, description: 'MongoDB request failed' })
  @ApiResponse({ status: 503, description: 'MongoDB request timed out' })
  listIds(
    @Query() query: ResourceIdsQueryDto,
    @Req() request: Request,
  ): Promise<ResourceIdPageDto> {
    return this.resourceIdsService.listPage(request.tenantId, {
      cursor: query.cursor,
      limit: query.limit,
    });
  }
}
