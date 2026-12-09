import {
  BadGatewayException,
  HttpException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model } from 'mongoose';
import { Resource } from 'src/common/schemas/resource.schema';
import { RESOURCE_IDS_DEFAULT_LIMIT } from './dto/resource-ids-query.dto';
import {
  ResourceIdDto,
  ResourceIdPageDto,
} from './dto/resource-ids-response.dto';
import {
  decodeResourceIdsCursor,
  encodeResourceIdsCursor,
} from './resource-ids.cursor';

/**
 * Covers the query (index only, no document fetch). The loader creates it
 * (ISS-2679); until it exists the query falls back to the two-field index,
 * which is correct but reads each document for `contentChangedAt`.
 */
export const RESOURCE_IDS_COVERING_INDEX = {
  tenant_id: 1,
  serviceAtLocationId: 1,
  '_sync.contentChangedAt': 1,
} as const;
export const RESOURCE_IDS_FALLBACK_INDEX = {
  tenant_id: 1,
  serviceAtLocationId: 1,
} as const;

/** One page stays well under the nightly job's patience and Mongo's. */
export const RESOURCE_IDS_MAX_TIME_MS = 20_000;

const PROJECTION = {
  _id: 0,
  serviceAtLocationId: 1,
  '_sync.contentChangedAt': 1,
} as const;

interface ResourceIdRow {
  serviceAtLocationId: string;
  _sync?: { contentChangedAt?: unknown };
}

/**
 * Lists every resource id of one tenant for Norse's sitemap job, by keyset on
 * `serviceAtLocationId`. Reads two fields only, from a secondary when there
 * is one. Not for the request path: see docs/resource-id-listing.md.
 */
@Injectable()
export class ResourceIdsService {
  private readonly logger = new Logger(ResourceIdsService.name);

  constructor(
    @InjectModel(Resource.name) private readonly resourceModel: Model<Resource>,
  ) {}

  async listPage(
    tenantId: string,
    options: { cursor?: string; limit?: number },
  ): Promise<ResourceIdPageDto> {
    const limit = options.limit ?? RESOURCE_IDS_DEFAULT_LIMIT;
    const after =
      options.cursor === undefined
        ? undefined
        : decodeResourceIdsCursor(options.cursor, tenantId);

    const filter: FilterQuery<Resource> = {
      tenant_id: tenantId,
      // $type keeps the first page to string ids, the same bracket $gt uses.
      serviceAtLocationId:
        after === undefined ? { $type: 'string' } : { $gt: after },
    };

    // One extra row tells whether another page exists, so the last page
    // carries nextCursor: null instead of sending the caller to an empty one.
    const rows = await this.find(filter, limit + 1);
    const page = rows.slice(0, limit);
    const items: ResourceIdDto[] = page.map((row) => ({
      id: row.serviceAtLocationId,
      contentChangedAt: toIsoOrNull(row._sync?.contentChangedAt),
    }));

    return {
      items,
      nextCursor:
        rows.length > limit
          ? encodeResourceIdsCursor(
              tenantId,
              page[page.length - 1].serviceAtLocationId,
            )
          : null,
    };
  }

  private async find(
    filter: FilterQuery<Resource>,
    limit: number,
  ): Promise<ResourceIdRow[]> {
    try {
      try {
        return await this.query(filter, limit, RESOURCE_IDS_COVERING_INDEX);
      } catch (error) {
        if (!isMissingHintIndex(error)) throw error;
        return await this.query(filter, limit, RESOURCE_IDS_FALLBACK_INDEX);
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      if (isTimeout(error)) {
        this.logger.error('Resource id listing timed out');
        throw new ServiceUnavailableException('Resource id listing timed out');
      }
      this.logger.error(
        `Resource id listing failed: ${(error as Error)?.message}`,
      );
      throw new BadGatewayException('Resource id listing failed');
    }
  }

  private query(
    filter: FilterQuery<Resource>,
    limit: number,
    hint: Record<string, 1>,
  ): Promise<ResourceIdRow[]> {
    return this.resourceModel
      .find(filter, PROJECTION)
      .sort({ serviceAtLocationId: 1 })
      .limit(limit)
      .hint(hint)
      .read('secondaryPreferred')
      .maxTimeMS(RESOURCE_IDS_MAX_TIME_MS)
      .lean<ResourceIdRow[]>()
      .exec();
  }
}

function toIsoOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const date =
    value instanceof Date
      ? value
      : typeof value === 'string'
        ? new Date(value)
        : null;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
}

interface MongoLikeError {
  code?: number;
  codeName?: string;
  name?: string;
  message?: string;
}

/** `hint provided does not correspond to an existing index` (BadValue). */
function isMissingHintIndex(error: unknown): boolean {
  const e = error as MongoLikeError;
  return (
    (e?.code === 2 || e?.codeName === 'BadValue') &&
    /hint/i.test(e?.message ?? '')
  );
}

function isTimeout(error: unknown): boolean {
  const e = error as MongoLikeError;
  return (
    e?.code === 50 ||
    e?.codeName === 'MaxTimeMSExpired' ||
    e?.name === 'MongoNetworkTimeoutError' ||
    e?.name === 'MongoServerSelectionError'
  );
}
