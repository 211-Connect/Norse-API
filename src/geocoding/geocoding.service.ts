import {
  Injectable,
  BadRequestException,
  InternalServerErrorException,
  Logger,
  Inject,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import {
  ForwardGeocodeQueryDto,
  ForwardGeocodeResponseDto,
  GeocodingPlaceType,
  GeocodingProvider,
  ReverseGeocodeQueryDto,
  ReverseGeocodeResponseDto,
} from './dto/geocoding.dto';
import { IGeocodingProvider } from './providers/geocoding-provider.interface';
import { RegionService } from 'src/region/internal';

export const GEOCODING_PROVIDERS_TOKEN = 'GEOCODING_PROVIDERS';

@Injectable()
export class GeocodingService {
  private readonly logger = new Logger(GeocodingService.name);
  private readonly cacheTTL = 7 * 24 * 60 * 60 * 1000; // 7 days in milliseconds

  constructor(
    @Inject(GEOCODING_PROVIDERS_TOKEN)
    private readonly providers: Record<GeocodingProvider, IGeocodingProvider>,
    @Inject(CACHE_MANAGER) private cacheManager: Cache,
    private readonly regionService: RegionService,
  ) {}

  private getProvider(
    module: GeocodingProvider = GeocodingProvider.MAPBOX,
  ): IGeocodingProvider {
    const provider = this.providers[module];
    if (!provider) {
      throw new BadRequestException(`Unknown geocoding module: ${module}`);
    }
    return provider;
  }

  /**
   * Forward geocode - convert address to coordinates
   */
  async forwardGeocode(
    query: ForwardGeocodeQueryDto,
  ): Promise<ForwardGeocodeResponseDto[]> {
    const { address, locale = 'en', limit = 5 } = query;
    const providerKey = query.provider ?? GeocodingProvider.MAPBOX;
    if (query.types && providerKey !== GeocodingProvider.MAPBOX) {
      throw new BadRequestException(
        `types is supported only by the ${GeocodingProvider.MAPBOX} provider`,
      );
    }
    const types = query.types ? [...query.types].sort().join(',') : '';
    // ~100 m: nearby biases share an entry. OpenCage ignores proximity.
    const proximity =
      query.proximity && providerKey === GeocodingProvider.MAPBOX
        ? query.proximity.map((n) => n.toFixed(3)).join(',')
        : '';
    // v2: Mapbox hits carry `region_id` (docs/area-search.md).
    const cacheKey = `geocode:forward:v2:${providerKey}:${address}:${locale}:${limit}:${types}:${proximity}`;

    const cachedResult =
      await this.cacheManager.get<ForwardGeocodeResponseDto[]>(cacheKey);
    if (cachedResult) {
      return cachedResult;
    }

    try {
      const results = await this.getProvider(query.provider).forwardGeocode(
        query,
      );
      if (providerKey === GeocodingProvider.MAPBOX) {
        await this.attachRegions(results);
      }
      await this.cacheManager.set(cacheKey, results, this.cacheTTL);
      return results;
    } catch (error) {
      this.logger.error(
        `Forward geocoding failed for address: ${address}`,
        error,
      );

      if (error instanceof BadRequestException) {
        throw error;
      }

      throw new InternalServerErrorException(
        'Failed to geocode address. Please try again later.',
      );
    }
  }

  async addressesOf(
    address: string,
    proximity: [number, number] | undefined,
    locale: string,
  ): Promise<ForwardGeocodeResponseDto[]> {
    return this.getProvider().forwardGeocode({
      address,
      locale,
      limit: 5,
      types: [GeocodingPlaceType.ADDRESS],
      ...(proximity && { proximity }),
    });
  }

  /**
   * Adds the id of the Region each hit is an area of (null for points). A
   * failed lookup leaves the hit a point rather than failing the geocode.
   */
  private async attachRegions(
    results: ForwardGeocodeResponseDto[],
  ): Promise<void> {
    await Promise.all(
      results.map(async (result) => {
        const region = await this.regionService
          .regionOf(result)
          .catch((error) => {
            this.logger.warn(
              `Region lookup failed for "${result.address}": ${error?.message}`,
            );
            return null;
          });
        result.region_id = region?.id ?? null;
      }),
    );
  }

  /**
   * Reverse geocode - convert coordinates to address
   */
  async reverseGeocode(
    query: ReverseGeocodeQueryDto,
  ): Promise<ReverseGeocodeResponseDto[]> {
    const { coordinates, locale = 'en', provider } = query;
    const providerKey = provider ?? GeocodingProvider.MAPBOX;
    const [lng, lat] = coordinates;
    // Round to 5 decimal places (~1.1m precision) to maximise cache hits
    // for coordinates that differ only due to GPS jitter or floating-point noise
    const roundedLng = parseFloat(lng.toFixed(5));
    const roundedLat = parseFloat(lat.toFixed(5));

    // Generate cache key
    const cacheKey = `geocode:reverse:v4:${providerKey}:${roundedLng},${roundedLat}:${locale}`;

    // Try to get from cache
    const cachedResult =
      await this.cacheManager.get<ReverseGeocodeResponseDto[]>(cacheKey);
    if (cachedResult) {
      this.logger.debug(
        `Cache hit for reverse geocode: ${roundedLng},${roundedLat}`,
      );
      return cachedResult;
    }

    this.logger.debug(
      `Cache miss for reverse geocode: ${roundedLng},${roundedLat}`,
    );

    try {
      const results = await this.getProvider(provider).reverseGeocode({
        coordinates: [roundedLng, roundedLat],
        locale,
      });
      await this.cacheManager.set(cacheKey, results, this.cacheTTL);
      return results;
    } catch (error) {
      this.logger.error(
        `Reverse geocoding failed for coordinates: ${lng},${lat}`,
        error,
      );

      if (error instanceof BadRequestException) {
        throw error;
      }

      throw new InternalServerErrorException(
        'Failed to reverse geocode coordinates. Please try again later.',
      );
    }
  }
}
