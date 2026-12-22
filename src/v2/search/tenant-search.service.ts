import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClassConstructor, plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { TenantConfigService } from 'src/cms-config/tenant-config.service';
import { HeadersDto } from 'src/common/dto/headers.dto';
import { SearchResourcesBodyDto } from 'src/search/dto/search-body.dto';
import { SearchResourcesQueryDto } from 'src/search/dto/search-query.dto';
import { QUERY_TOO_LONG_MESSAGE } from 'src/search/internal/query-log';
import { SearchService } from 'src/search/search.service';
import { V2SearchQueryDto, withCoords } from './dto/v2-search-query.dto';
import { translateOldNames } from './old-request-names';
import { isV2SearchEnabled } from './v2-search-enabled.guard';
import { V2SearchService } from './v2-search.service';

interface TenantSearchRequest {
  tenantId: string;
  headers: HeadersDto;
  /** Serialized `/search` params. v1 drops the ones only v2 knows. */
  params: Record<string, unknown>;
  body?: SearchResourcesBodyDto;
  /** The 400's message when `params` are not valid. */
  invalidMessage?: string;
}

/** Stored `coords` as `lat` and `lng`, read as v1 reads them. The params' own `lat` and `lng` win. */
const withLatLng = ({
  coords,
  ...params
}: Record<string, unknown>): Record<string, unknown> => {
  if (params.lat !== undefined || params.lng !== undefined) return params;
  const point = plainToInstance(SearchResourcesQueryDto, { coords }).coords;
  return point ? { ...params, lng: point[0], lat: point[1] } : params;
};

/**
 * The search a printed list runs in process (printable directories and
 * guides): v2 for a v2 tenant (`enableV2Api` and `V2_SEARCH_ENABLED=true`),
 * v1 for the others, so print lists what the tenant's search page does. A v2
 * failure is not retried on v1.
 */
@Injectable()
export class TenantSearchService {
  constructor(
    private readonly searchService: SearchService,
    private readonly v2SearchService: V2SearchService,
    private readonly tenantConfigService: TenantConfigService,
    private readonly configService: ConfigService,
  ) {}

  async search({
    tenantId,
    headers,
    params,
    body,
    invalidMessage = 'Invalid serialized search query params',
  }: TenantSearchRequest) {
    if (!(await this.usesV2Search(tenantId))) {
      const query = this.parseOrThrow(
        SearchResourcesQueryDto,
        params,
        invalidMessage,
      );
      return this.searchService.searchResources({ headers, query, body });
    }

    const query = withCoords(
      this.parseOrThrow(
        V2SearchQueryDto,
        translateOldNames(this.toV2Params(withLatLng(params))),
        invalidMessage,
      ),
    );
    return this.v2SearchService.search({ headers, query, body });
  }

  private async usesV2Search(tenantId: string): Promise<boolean> {
    return (
      isV2SearchEnabled(this.configService) &&
      (await this.tenantConfigService.isV2Tenant(tenantId))
    );
  }

  /** No questions, and one entry per site: paper can't ask or unfold. */
  private toV2Params(params: Record<string, unknown>): Record<string, unknown> {
    const taxonomyScope =
      params.query_type === 'taxonomy'
        ? { query: '', taxonomy: params.query }
        : {};

    return {
      ...params,
      ...taxonomyScope,
      clarify: 'never',
      group_by: 'location',
    };
  }

  private parseOrThrow<T extends object>(
    dto: ClassConstructor<T>,
    raw: unknown,
    invalidMessage: string,
  ): T {
    const parsed = plainToInstance(dto, raw);
    const errors = validateSync(parsed, {
      whitelist: true,
      forbidNonWhitelisted: false,
    });

    if (errors.length > 0) {
      const tooLong = errors.some(
        (error) =>
          error.property === 'query' &&
          error.constraints?.isQueryWithinMaxLength !== undefined,
      );
      throw new BadRequestException(
        tooLong ? QUERY_TOO_LONG_MESSAGE : invalidMessage,
      );
    }

    return parsed;
  }
}
