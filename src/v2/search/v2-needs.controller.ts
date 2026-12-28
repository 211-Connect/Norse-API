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
    summary: 'The need areas and their needs, named in one language (draft)',
    description:
      'The 16 need areas, each with its needs. Names in `need_names` of a search answer come from the same list.',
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
