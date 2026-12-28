import {
  Controller,
  Get,
  Param,
  Query,
  Post,
  Version,
  Body,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import {
  UsageMetricsService,
  resourceOutcomeFromError,
} from 'src/metrics/usage-metrics.service';
import { ResourceService } from './resource.service';
import {
  ApiBody,
  ApiExtraModels,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CustomHeaders } from 'src/common/decorators/CustomHeaders';
import { ZodValidationPipe } from 'src/common/pipes/zod-validation-pipe';
import { HeadersDto, headersSchema } from 'src/common/dto/headers.dto';
import { ApiTenantIdQuery, ApiLocaleQuery } from 'src/common/decorators';
import {
  RequireCdnUrlMirrors,
  SetCdnCacheTTL,
} from 'src/common/decorators/cdn-cache-ttl.decorator';
import { FIFTEEN_MINUTES } from 'src/common/const';
import { ResourceViewQueryDto } from './dto/resource-view.query.dto';
import { ResourceTitlesDto } from './dto/resource-titles.dto';
import {
  ResourceBatchDto,
  ResourceBatchResponseDto,
} from './dto/resource-batch.dto';
import { RESOURCE_EXAMPLE } from './dto/resource-examples';
import { ResourceNotFoundResponseDto } from './dto/resource-not-found.dto';
import {
  TransformedResource,
  ResourceBatchResponse,
} from './types/resource-response.types';
import { TransformedResourceOpenApiDto } from './dto/transformed-resource.openapi.dto';
import { ArcjetGuard } from 'src/common/guards/arcjet.guard';
import { X_TENANT_ID_HEADER_DESCRIPTION } from 'src/common/swagger/header-descriptions';
import { V1_AND_LEGACY } from '../common/versioning/api-version';
import { ApiResourceNavigationHeaders } from '../analytics/v2/context/analytics-context.swagger';
import { ResourceFetchEventService } from '../analytics/v2/events/resource-fetch-event.service';

@ApiTags('Resource')
@ApiExtraModels(TransformedResourceOpenApiDto)
@Controller('resource')
@ApiTenantIdQuery()
@ApiLocaleQuery()
export class ResourceController {
  constructor(
    private readonly resourceService: ResourceService,
    private readonly usageMetrics: UsageMetricsService,
    private readonly resourceFetchEvents: ResourceFetchEventService,
  ) {}

  @Get(':id')
  @Version(V1_AND_LEGACY)
  @UseGuards(ArcjetGuard)
  @SetCdnCacheTTL(FIFTEEN_MINUTES)
  @RequireCdnUrlMirrors()
  @ApiHeader({ name: 'accept-language', required: true })
  @ApiHeader({
    name: 'x-tenant-id',
    required: true,
    description: X_TENANT_ID_HEADER_DESCRIPTION,
  })
  @ApiParam({ name: 'id' })
  @ApiResourceNavigationHeaders()
  @ApiResponse({
    status: 200,
    type: TransformedResourceOpenApiDto,
    example: RESOURCE_EXAMPLE,
  })
  @ApiResponse({
    status: 404,
    description:
      'No resource for this id in this tenant. When the id was re-keyed, `redirect` names its new path.',
    type: ResourceNotFoundResponseDto,
  })
  async getResourceById(
    @Param('id') id: string,
    @CustomHeaders(new ZodValidationPipe(headersSchema)) headers: HeadersDto,
    @Req() req: Request,
  ): Promise<TransformedResource> {
    try {
      const resource = await this.trackResource(
        req,
        this.resourceService.findById(id, { headers }),
      );
      this.resourceFetchEvents.record(req, id, 'found');
      return resource;
    } catch (error) {
      if (resourceOutcomeFromError(error) === 'not_found') {
        this.resourceFetchEvents.record(req, id, 'not_found');
      }
      throw error;
    }
  }

  @Get('original/:id')
  @SetCdnCacheTTL(FIFTEEN_MINUTES)
  @RequireCdnUrlMirrors()
  @Version(V1_AND_LEGACY)
  @UseGuards(ArcjetGuard)
  @ApiHeader({ name: 'accept-language', required: true })
  @ApiHeader({
    name: 'x-tenant-id',
    required: true,
    description: X_TENANT_ID_HEADER_DESCRIPTION,
  })
  @ApiParam({ name: 'id', description: 'Original Resource ID' }) // Updated description
  @ApiResourceNavigationHeaders()
  @ApiResponse({
    status: 200,
    type: TransformedResourceOpenApiDto,
    example: RESOURCE_EXAMPLE,
  })
  @ApiResponse({
    status: 404,
    description:
      'No resource for this id in this tenant. When the id was re-keyed, `redirect` names its new path.',
    type: ResourceNotFoundResponseDto,
  })
  getResourceByOriginalId(
    @Param('id') id: string, // The path parameter named id, but it is original ID
    @CustomHeaders(new ZodValidationPipe(headersSchema)) headers: HeadersDto,
    @Req() req: Request,
  ): Promise<TransformedResource> {
    return this.trackResource(
      req,
      this.resourceService.findByOriginalId(id, {
        headers,
      }),
    );
  }

  @Post('titles')
  @Version(V1_AND_LEGACY)
  @ApiHeader({
    name: 'x-tenant-id',
    required: true,
    description: X_TENANT_ID_HEADER_DESCRIPTION,
  })
  @ApiOperation({
    summary: 'Get resource titles by IDs',
    description:
      'Returns display titles for the provided list of resource UUIDs.',
  })
  @ApiBody({ type: ResourceTitlesDto })
  @ApiResponse({
    status: 200,
    description: 'Successfully retrieved resource titles',
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid request body',
  })
  getResourceTitlesByIds(
    @Body() dto: ResourceTitlesDto,
    @CustomHeaders(new ZodValidationPipe(headersSchema)) headers: HeadersDto,
  ): Promise<{ id: string; displayName: string }[]> {
    return this.resourceService.findTitlesByIds(
      dto.ids,
      headers['x-tenant-id'],
    );
  }

  @Post('batch')
  @Version(V1_AND_LEGACY)
  @SetCdnCacheTTL(FIFTEEN_MINUTES)
  @RequireCdnUrlMirrors()
  @ApiHeader({ name: 'accept-language', required: true })
  @ApiHeader({
    name: 'x-tenant-id',
    required: true,
    description: X_TENANT_ID_HEADER_DESCRIPTION,
  })
  @ApiOperation({
    summary: 'Batch fetch resources by IDs',
    description:
      'Fetches multiple resources by their UUIDs. Returns a structured response with successful resources and errors for failed IDs. Supports partial success.',
  })
  @ApiBody({ type: ResourceBatchDto })
  @ApiResponse({
    status: 200,
    description: 'Batch operation completed (may include partial failures)',
    type: ResourceBatchResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid request body',
  })
  async getResourcesBatch(
    @Body() dto: ResourceBatchDto,
    @Query() query: ResourceViewQueryDto,
    @CustomHeaders(new ZodValidationPipe(headersSchema)) headers: HeadersDto,
  ): Promise<ResourceBatchResponse> {
    return this.resourceService.findManyByIds(dto.ids, {
      headers,
      view: query.view,
    });
  }

  /**
   * Records the usage counter once the lookup settles: `found` on a document,
   * `not_found` for a 404, `error` for anything else.
   */
  private async trackResource<T>(
    req: Request | undefined,
    pending: Promise<T>,
  ): Promise<T> {
    const context = {
      tenantId: req?.tenantId,
      acceptLanguage: req?.headers?.['accept-language'],
    };
    try {
      const resource = await pending;
      this.usageMetrics.recordResourceRequest(context, 'found');
      return resource;
    } catch (error) {
      this.usageMetrics.recordResourceRequest(
        context,
        resourceOutcomeFromError(error),
      );
      throw error;
    }
  }
}
