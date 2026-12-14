import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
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
import { ProvenanceService } from './provenance.service';
import {
  LINEAGE_LANE_HEADER,
  LINEAGE_LANES,
  LineageLane,
  LineageSaturatedError,
} from './lineage-lanes';

/** The caller's lane from `x-lineage-lane`; absent is bulk, anything else a 400. */
function laneOf(header: string | undefined): LineageLane {
  if (header === undefined || header === '') return 'bulk';
  const lane = header.trim().toLowerCase();
  if ((LINEAGE_LANES as readonly string[]).includes(lane)) {
    return lane as LineageLane;
  }
  throw new BadRequestException(
    `${LINEAGE_LANE_HEADER} must be one of: ${LINEAGE_LANES.join(', ')}`,
  );
}

/** A full lane is a 429 with Retry-After; the caller treats it as Lineage Unavailable. */
async function saturatedAs429<T>(
  res: Response,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof LineageSaturatedError) {
      res.setHeader('Retry-After', String(error.retryAfterSeconds));
      throw new HttpException(
        'Lineage unavailable: too many lineage requests. Retry after the Retry-After seconds; never store.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    throw error;
  }
}

const LANE_HEADER_DOC = {
  name: LINEAGE_LANE_HEADER,
  required: false,
  description:
    'Priority lane: interactive (a person is waiting, e.g. ServiceNet) or bulk (Dagster). Defaults to bulk.',
  schema: { type: 'string', enum: [...LINEAGE_LANES], default: 'bulk' },
};

const TOO_MANY = {
  status: 429,
  description:
    "Lineage unavailable: the caller's lane is busy (it is already running its limit of requests, or its queue is full). Retry after Retry-After seconds; never store.",
};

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
@UseGuards(InternalApiGuard)
@Controller('internal/lineage')
export class ProvenanceController {
  constructor(private readonly provenanceService: ProvenanceService) {}

  @Post('provenance')
  @Version(V1_AND_LEGACY)
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Where each shown value came from, and whether an edit to it can be written back to its source. 1 to 50 cells; a single lookup is a batch of one. Send batches one after another: a second bulk request while one runs is a 429.',
  })
  @ApiHeader(LANE_HEADER_DOC)
  @ApiBody({ type: ProvenanceRequestDto })
  @ApiResponse({
    status: 200,
    type: ProvenanceResponseDto,
    description: 'Every cell is a fact the caller may store.',
  })
  @ApiResponse({
    status: 400,
    description:
      "A caller's mistake: unknown Resource Writer, malformed cell, over 50 cells.",
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid internal API key',
  })
  @ApiResponse({ status: 413, description: 'Request body over 2 MB' })
  @ApiResponse(TOO_MANY)
  @ApiResponse({
    status: 503,
    description:
      'Lineage unavailable: a source could not be read. Retry; never store.',
  })
  async provenance(
    @Body() body: ProvenanceRequestDto,
    @Headers(LINEAGE_LANE_HEADER) laneHeader: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ProvenanceResponseDto> {
    const lane = laneOf(laneHeader);
    return saturatedAs429(res, async () => ({
      results: await this.provenanceService.provenance(body.cells, lane),
    }));
  }

  @Get('writers/:resourceWriterId/fields')
  @Version(V1_AND_LEGACY)
  @ApiOperation({
    summary:
      "Field Lineage: how each HSDS column of the writer's ELT project relates to its source columns (copy, id, transformed, constant), and the app-field bindings.",
  })
  @ApiHeader(LANE_HEADER_DOC)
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
  @ApiResponse(TOO_MANY)
  @ApiResponse({ status: 503, description: 'Lineage unavailable. Retry.' })
  async fields(
    @Param() params: FieldLineageParamsDto,
    @Query() query: FieldLineageQueryDto,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Headers(LINEAGE_LANE_HEADER) laneHeader: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<FieldLineageResponseDto | undefined> {
    const lane = laneOf(laneHeader);
    const lineage = await saturatedAs429(res, () =>
      this.provenanceService.fieldLineage(
        params.resourceWriterId,
        query.sourcePrefix ?? null,
        lane,
      ),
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
