import type { V2SearchQueryDto } from './dto/v2-search-query.dto';
import type { V2SearchResponseDto } from './dto/v2-search-response.dto';
import { toV2Region } from './typed-town/to-v2-region';
import type { TownOutcome } from './understanding/typed-text';

export function locationFields(
  dto: V2SearchQueryDto,
  resolution: TownOutcome | undefined,
): Pick<V2SearchResponseDto, 'location_used' | 'location_note'> {
  if (!resolution) return {};
  if (resolution.kind === 'apply') {
    return {
      location_used: {
        source: 'query',
        region: toV2Region(resolution.region),
        matched_text: resolution.matched_text,
      },
    };
  }
  const location_used: V2SearchResponseDto['location_used'] = {
    source: dto.region?.length || dto.coords ? 'request' : 'none',
    ...(resolution.failed && { town_lookup_failed: true as const }),
  };
  return resolution.kind === 'offer'
    ? {
        location_used,
        location_note: {
          type: 'offer',
          reason: resolution.reason,
          options: resolution.options.map((option) => ({
            ...option,
            region: toV2Region(option.region),
          })),
        },
      }
    : { location_used };
}
