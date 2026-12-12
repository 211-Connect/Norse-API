import { ApiProperty } from '@nestjs/swagger';

export class ResourceIdDto {
  @ApiProperty({
    description:
      'Service-at-location id, the id in resource detail URLs (`/search/<id>`).',
    example: '96dd2e4d-d313-5517-a2c6-0cd7950ee631',
  })
  id: string;

  @ApiProperty({
    description:
      "When the record's content last changed (ISO 8601, UTC), from `_sync.contentChangedAt`. Null when the record does not carry it.",
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2026-12-09T11:39:46.069Z',
  })
  contentChangedAt: string | null;
}

export class ResourceIdPageDto {
  @ApiProperty({
    description:
      'One page of the tenant’s resources, in ascending `id` order. Shared records are included: each tenant holds its own copy.',
    type: [ResourceIdDto],
  })
  items: ResourceIdDto[];

  @ApiProperty({
    description:
      'Pass as `cursor` to get the next page; null on the last page.',
    type: String,
    nullable: true,
  })
  nextCursor: string | null;
}
