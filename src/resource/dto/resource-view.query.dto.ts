import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

/**
 * How much of each resource an endpoint returning many of them sends.
 * `list` leaves out `serviceArea`: an outline of up to 70 KB (a whole state)
 * that lists, cards and PDFs don't show, and most of a response's size.
 */
export const RESOURCE_VIEWS = ['full', 'list'] as const;
export type ResourceView = (typeof RESOURCE_VIEWS)[number];

export class ResourceViewQueryDto {
  @ApiPropertyOptional({
    description:
      'How much of each resource to return. `list` leaves out `serviceArea`, ' +
      'the service area outline, which is most of the size of a response with ' +
      'many resources. `full` returns everything.',
    enum: RESOURCE_VIEWS,
    default: 'full',
  })
  @IsOptional()
  @IsIn(RESOURCE_VIEWS)
  view?: ResourceView;
}
