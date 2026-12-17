import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { HeadersDto } from 'src/common/dto/headers.dto';
import { PrintableDirectoryPreviewSectionResourceDto } from 'src/printable-directory/dto';
import { RegionService } from 'src/region/internal/region.service';
import { ResourceService } from 'src/resource/resource.service';
import { SearchResourcesQueryDto } from 'src/search/dto/search-query.dto';
import { SearchService } from 'src/search/search.service';
import {
  GuidePreviewRequestDto,
  GuidePreviewSourceDto,
} from './dto/guide-preview.request.dto';
import { GuidePreviewResponseDto } from './dto/guide-preview.response.dto';

/** The search API's own bounds for `limit`. */
const SEARCH_MIN_LIMIT = 25;
const SEARCH_MAX_LIMIT = 300;

/**
 * Hits fetched per source beyond the section's limit, so a section that
 * loses some to earlier sections (duplicates) or to hits that fail to load
 * isn't left short.
 */
const DUPLICATE_HEADROOM = 25;
const UNLOADABLE_HEADROOM = 10;

/** Rounds of refilling slots whose hit failed to load. */
const MAX_LOAD_ROUNDS = 3;

type SearchHits = Awaited<ReturnType<SearchService['searchResources']>>;

/** The resource ids of a search response, in relevance order. */
export function hitResourceIds(response: SearchHits): string[] {
  return response.search.hits.hits
    .map(
      (hit) =>
        hit?._source?.service_at_location_id ?? hit?._source?.id ?? hit?._id,
    )
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
}

/**
 * Picks each section's resources from its sources' hits: sources in order,
 * each in relevance order, no repeats within a section, and, with
 * `removeDuplicates`, none already taken by an earlier section. Pure.
 */
export function pickSectionIds(
  sections: { maxResources: number; sourceIds: string[][] }[],
  removeDuplicates: boolean,
): string[][] {
  const taken = new Set<string>();
  return sections.map((section) => {
    const picked: string[] = [];
    const inSection = new Set<string>();
    for (const ids of section.sourceIds) {
      for (const id of ids) {
        if (picked.length >= section.maxResources) break;
        if (inSection.has(id) || (removeDuplicates && taken.has(id))) continue;
        inSection.add(id);
        picked.push(id);
      }
    }
    if (removeDuplicates) picked.forEach((id) => taken.add(id));
    return picked;
  });
}

/** Longitude, latitude: the search API's `coords` order. */
type LngLat = [number, number];

/**
 * Resolves a printable guide (docs/printable-guides.md): every source of
 * every section is an ordinary search in the guide's area, run in parallel,
 * nearest first; sections are then filled in order, removing duplicates
 * across sections when asked, and the kept resources are loaded in one
 * batch.
 */
@Injectable()
export class PrintableGuideService {
  private readonly logger = new Logger(PrintableGuideService.name);

  constructor(
    private readonly searchService: SearchService,
    private readonly resourceService: ResourceService,
    private readonly regionService: RegionService,
  ) {}

  async preview(
    request: GuidePreviewRequestDto,
    tenantId: string,
    locale: string | undefined,
    headers: HeadersDto,
  ): Promise<GuidePreviewResponseDto> {
    const previewLocale = locale || headers['accept-language'] || 'en';
    const searchHeaders: HeadersDto = {
      ...headers,
      'x-tenant-id': tenantId,
      'accept-language': previewLocale,
    };
    const removeDuplicates = request.removeDuplicates !== false;
    const origin = await this.origin(request);

    const sourceIds = await Promise.all(
      request.sections.map((section) => {
        const limit = Math.min(
          SEARCH_MAX_LIMIT,
          Math.max(
            SEARCH_MIN_LIMIT,
            section.maxResources +
              (removeDuplicates ? DUPLICATE_HEADROOM : UNLOADABLE_HEADROOM),
          ),
        );
        return Promise.all(
          section.sources.map((source) =>
            this.searchSource(source, request, origin, limit, searchHeaders),
          ),
        );
      }),
    );

    // A hit can fail to load (gone from the store since it was indexed): its
    // slot goes to the next hit, so pick again without it and load the
    // newcomers, a few rounds at most.
    const resources = new Map<
      string,
      PrintableDirectoryPreviewSectionResourceDto
    >();
    const unloadable = new Set<string>();
    const pick = () =>
      pickSectionIds(
        request.sections.map((section, index) => ({
          maxResources: section.maxResources,
          sourceIds: sourceIds[index].map((ids) =>
            ids.filter((id) => !unloadable.has(id)),
          ),
        })),
        removeDuplicates,
      );
    let picked = pick();
    for (let round = 0; round < MAX_LOAD_ROUNDS; round += 1) {
      const toLoad = [...new Set(picked.flat())].filter(
        (id) => !resources.has(id),
      );
      if (toLoad.length === 0) break;
      const loaded = await this.loadResources(toLoad, searchHeaders);
      for (const id of toLoad) {
        const resource = loaded.get(id);
        if (resource) resources.set(id, resource);
        else unloadable.add(id);
      }
      if (loaded.size === toLoad.length) break;
      picked = pick();
    }

    return {
      locale: previewLocale,
      region: request.region,
      generatedAt: new Date().toISOString(),
      sections: request.sections.map((section, index) => ({
        id: section.id,
        heading: section.heading,
        description: section.description ?? '',
        maxResources: section.maxResources,
        resources: picked[index]
          .map((id) => resources.get(id))
          .filter(
            (
              resource,
            ): resource is PrintableDirectoryPreviewSectionResourceDto =>
              Boolean(resource),
          ),
      })),
    };
  }

  /**
   * Where distances are measured from: the request's point, else the area's
   * centroid. A printed guide is for one place, so its searches list the
   * nearest first: an area search also returns services elsewhere whose
   * service area reaches it (e.g. statewide), which by relevance alone can
   * crowd out the ones in the area. Without either, relevance order.
   */
  private async origin(
    request: GuidePreviewRequestDto,
  ): Promise<LngLat | undefined> {
    if (request.coords) {
      return [request.coords.longitude, request.coords.latitude];
    }
    if (!request.region) return undefined;
    try {
      const [summary] = await this.regionService.getSummaries([request.region]);
      const centroid = summary?.centroid;
      return centroid ? [centroid.lng, centroid.lat] : undefined;
    } catch (error) {
      this.logger.warn(
        { err: error, region: request.region },
        'No centroid for a guide area; listing by relevance',
      );
      return undefined;
    }
  }

  private async searchSource(
    source: GuidePreviewSourceDto,
    request: GuidePreviewRequestDto,
    origin: LngLat | undefined,
    limit: number,
    headers: HeadersDto,
  ): Promise<string[]> {
    const query = plainToInstance(SearchResourcesQueryDto, {
      query: source.query,
      query_type: source.queryType,
      region: request.region,
      ...(origin && { coords: origin, sort: 'distance' }),
      // With a region the area's shape is searched; a radius only without.
      distance: request.region ? undefined : request.distance,
      limit,
    });
    const errors = validateSync(query, {
      whitelist: true,
      forbidNonWhitelisted: false,
    });
    if (errors.length > 0) {
      throw new BadRequestException(
        `Invalid guide source search: ${source.queryType} "${source.query}"`,
      );
    }
    const response = await this.searchService.searchResources({
      headers,
      query,
    });
    return hitResourceIds(response);
  }

  private async loadResources(
    ids: string[],
    headers: HeadersDto,
  ): Promise<Map<string, PrintableDirectoryPreviewSectionResourceDto>> {
    if (ids.length === 0) return new Map();
    const batch = await this.resourceService.findManyByIds(ids, { headers });
    if (batch.errors.length > 0) {
      this.logger.warn(
        batch.errors,
        'Errors occurred while resolving resources for a guide',
      );
    }
    // Keyed by the requested (hit) id, which can differ from the loaded
    // resource's own `_id`; the response carries the resource's.
    const loaded = new Map<
      string,
      PrintableDirectoryPreviewSectionResourceDto
    >();
    for (const id of ids) {
      const resource = batch.data[id];
      if (resource) loaded.set(id, { id: resource._id, resource });
    }
    return loaded;
  }
}
