import { Body, Controller, HttpCode, Post, Query, Req } from '@nestjs/common';
import {
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Request } from 'express';
import { ApiLocaleQuery, ApiTenantIdQuery } from 'src/common/decorators';
import { CustomHeaders } from 'src/common/decorators/CustomHeaders';
import { HeadersDto, headersSchema } from 'src/common/dto/headers.dto';
import { ZodValidationPipe } from 'src/common/pipes/zod-validation-pipe';
import { X_TENANT_ID_HEADER_DESCRIPTION } from 'src/common/swagger/header-descriptions';
import { PrintableDirectoryPreviewQueryDto } from 'src/printable-directory/dto';
import { V1_AND_LEGACY } from '../common/versioning/api-version';
import { GuidePreviewRequestDto } from './dto/guide-preview.request.dto';
import { GuidePreviewResponseDto } from './dto/guide-preview.response.dto';
import { PrintableGuideService } from './printable-guide.service';

/**
 * Printable guides for anonymous visitors (docs/printable-guides.md). The
 * guide template comes in the body: templates live in Norse's CMS, so this
 * stores nothing and needs no sign-in, only the tenant.
 */
@ApiTags('Printable Guides (Public)')
@Controller({
  path: 'printable-guides/public',
  version: V1_AND_LEGACY,
})
@ApiTenantIdQuery()
@ApiLocaleQuery()
@ApiHeader({
  name: 'x-tenant-id',
  required: true,
  description: X_TENANT_ID_HEADER_DESCRIPTION,
})
@ApiHeader({
  name: 'accept-language',
  required: false,
  schema: { default: 'en' },
})
export class PrintableGuidePublicController {
  constructor(private readonly printableGuideService: PrintableGuideService) {}

  @Post('preview')
  @HttpCode(200)
  @ApiOkResponse({ type: GuidePreviewResponseDto })
  @ApiOperation({
    summary: 'Resolve a printable guide for an area',
    description:
      'Runs every source of every section as a search in the area and ' +
      'returns each section’s resources: sources in order, relevance order ' +
      'within each, at most maxResources, and, with removeDuplicates, a ' +
      'resource only in the first section that has it. Public; the tenant ' +
      'decides the data and the area-match settings.',
  })
  preview(
    @Body() body: GuidePreviewRequestDto,
    @Query() query: PrintableDirectoryPreviewQueryDto,
    @Req() request: Request,
    @CustomHeaders(new ZodValidationPipe(headersSchema)) headers: HeadersDto,
  ): Promise<GuidePreviewResponseDto> {
    return this.printableGuideService.preview(
      body,
      request.tenantId,
      query.locale,
      headers,
      query.view,
    );
  }
}
