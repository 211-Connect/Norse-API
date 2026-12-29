import { Controller, Get, Query, UseGuards, Version } from '@nestjs/common';
import {
  ApiExcludeController,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { SetCdnCacheTTL } from '../../common/decorators/cdn-cache-ttl.decorator';
import { THIRTY_MINUTES } from '../../common/const/thirty-minutes';
import { ParameterBadRequestException } from '../../common/errors/api-error';
import { parseExactLanguage } from '../../common/locales';
import { needCatalog } from './answer/need-names';
import { V2NeedCatalogDto } from './answer/answer.dto';
import { V2SearchEnabledGuard } from './v2-search-enabled.guard';

@ApiExcludeController()
@ApiTags('v2-search')
@Controller('needs')
export class V2NeedsController {
  @Get()
  @Version('2')
  @UseGuards(V2SearchEnabledGuard)
  @SetCdnCacheTTL(THIRTY_MINUTES)
  @ApiOperation({
    summary: 'The need areas and their needs, explained (draft)',
    description:
      'A need is one thing a person lacks, with a fixed code. This list has 16 areas, each with its needs. To pick a need, read `definition`, then `tell_apart`, and compare the other needs that `tell_apart` names by code. Example: a person asks for Medicaid. The short description of `N-MON-03` (Government Benefits) names Medicaid, but its `tell_apart` says that health coverage is `N-HLT-02` (Getting Health Insurance). Send `N-HLT-02`. Names in `need_names` of a search answer come from the same list. The `description`, `definition` and `tell_apart` texts are English only.',
  })
  @ApiQuery({
    name: 'locale',
    required: true,
    schema: { default: 'en' },
    description:
      'Required. Exactly one supported language code, for example `en` or `es`.',
  })
  @ApiResponse({ status: 200, type: V2NeedCatalogDto })
  @ApiResponse({ status: 400, description: 'Missing or unsupported `locale`.' })
  list(@Query('locale') locale?: string): V2NeedCatalogDto {
    if (typeof locale !== 'string') {
      const message = '`locale` is required.';
      throw new ParameterBadRequestException(message, [
        { parameter: 'locale', code: 'missing', message },
      ]);
    }
    return needCatalog(parseExactLanguage(locale));
  }
}
