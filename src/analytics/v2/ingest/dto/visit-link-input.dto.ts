import { ApiProperty } from '@nestjs/swagger';
import { Equals, IsBoolean, IsUUID } from 'class-validator';

import { BrowserEventDto } from '../../../contract/dto/browser-event.dto';

/**
 * `visit_link` as Norse sends it (ISS-3178): the page's raw `visitorId`, which Norse-API turns into
 * `visitorHash` and `keyVersion` (VisitorHashService) before the event is logged or queued. The stored shape
 * is VisitLinkEventDto. `userCoordinates`, which Norse adds to every browser event, is ignored: a visit link
 * has no place.
 */
export class VisitLinkInputDto extends BrowserEventDto {
  @ApiProperty({ enum: ['visit_link'] })
  @Equals('visit_link')
  event: 'visit_link';

  @ApiProperty({
    format: 'uuid',
    description:
      'The id the page keeps in localStorage (UUIDv7). Never logged, queued or stored.',
  })
  @IsUUID('7')
  visitorId: string;

  @ApiProperty({
    description:
      'The page made the visitorId just now: the browser had none (a new device, or its site data was cleared).',
  })
  @IsBoolean()
  isNewVisitor: boolean;
}
