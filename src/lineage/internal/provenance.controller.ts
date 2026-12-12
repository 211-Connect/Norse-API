import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
  Version,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiBody,
  ApiExcludeController,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiSecurity,
} from '@nestjs/swagger';
import { NotTenantScoped } from 'src/auth/gateway/gateway-principal';
import { InternalApiGuard } from 'src/common/guards/internal-api.guard';
import { V1_AND_LEGACY } from '../../common/versioning/api-version';
import {
  FieldLineageParamsDto,
  FieldLineageQueryDto,
  FieldLineageResponseDto,
  ProvenanceRequestDto,
  ProvenanceResponseDto,
} from './dto';
import { LineageCallerGuard } from './lineage-caller.guard';
import { ProvenanceService } from './provenance.service';

/**
 * Value Provenance for Dagster and ServiceNet (ADR 0039, ISS-2997). Internal and unpublished:
 * left out of the public OpenAPI document; documented by `npm run openapi:internal-lineage`.
 * Not tenant-scoped: a cell names its Resource Writer. See docs/internal-lineage.md.
 */
@ApiExcludeController()
@ApiSecurity('x-internal-api-key')
@ApiHeader({
  name: 'x-api-version',
  required: false,
  description: 'API version; defaults to 1 when omitted.',
  schema: { type: 'string', enum: ['1'], default: '1' },
})
@NotTenantScoped()
@UseGuards(InternalApiGuard, LineageCallerGuard)
@Controller('internal/lineage')
export class ProvenanceController {
  constructor(private readonly provenanceService: ProvenanceService) {}

  @Post('provenance')
  @Version(V1_AND_LEGACY)
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Where each shown value came from, and whether an edit to it can be written back to its source. 1 to 1,000 cells; a single lookup is a batch of one.',
  })
  @ApiBody({ type: ProvenanceRequestDto })
  @ApiResponse({
    status: 200,
    type: ProvenanceResponseDto,
    description: 'Every cell is a fact the caller may store.',
  })
  @ApiResponse({
    status: 400,
    description:
      "A caller's mistake: unknown Resource Writer, malformed cell, over 1,000 cells.",
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid internal API key',
  })
  @ApiResponse({
    status: 403,
    description: 'This gateway caller may not read lineage',
  })
  @ApiResponse({ status: 413, description: 'Request body over 2 MB' })
  @ApiResponse({
    status: 503,
    description:
      'Lineage unavailable: a source could not be read. Retry; never store.',
  })
  async provenance(
    @Body() body: ProvenanceRequestDto,
  ): Promise<ProvenanceResponseDto> {
    return { results: await this.provenanceService.provenance(body.cells) };
  }

  @Get('writers/:resourceWriterId/fields')
  @Version(V1_AND_LEGACY)
  @ApiOperation({
    summary:
      "Field Lineage: how each HSDS column of the writer's ELT project relates to its source columns (copy, id, transformed, constant), and the app-field bindings.",
  })
  @ApiResponse({ status: 200, type: FieldLineageResponseDto })
  @ApiResponse({
    status: 304,
    description: 'Not modified: the epoch (ETag) has not moved',
  })
  @ApiResponse({
    status: 400,
    description: 'Unknown Resource Writer, or a malformed prefix',
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid internal API key',
  })
  @ApiResponse({
    status: 403,
    description: 'This gateway caller may not read lineage',
  })
  @ApiResponse({ status: 503, description: 'Lineage unavailable. Retry.' })
  async fields(
    @Param() params: FieldLineageParamsDto,
    @Query() query: FieldLineageQueryDto,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<FieldLineageResponseDto | undefined> {
    const lineage = await this.provenanceService.fieldLineage(
      params.resourceWriterId,
      query.sourcePrefix ?? null,
    );
    if (lineage.epoch) {
      const etag = `"${lineage.epoch}"`;
      res.setHeader('ETag', etag);
      if (ifNoneMatch === etag) {
        res.status(304);
        return undefined;
      }
    }
    return lineage;
  }
}
