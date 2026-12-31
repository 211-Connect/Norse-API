import { ApiProperty } from '@nestjs/swagger';
import {
  Equals,
  IsBoolean,
  IsInt,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { BrowserEventDto } from './browser-event.dto';

/**
 * The stored visit_link (table visit_links): links a session to a device
 * without the device's id. The page sends its raw visitorId once per session;
 * Norse-API keeps only its HMAC (ISS-3178). This is the stored shape, not what
 * Norse sends.
 */
export class VisitLinkEventDto extends BrowserEventDto {
  @ApiProperty({ enum: ['visit_link'] })
  @Equals('visit_link')
  event: 'visit_link';

  @ApiProperty({
    minLength: 64,
    maxLength: 64,
    description:
      'HMAC-SHA256 of the visitorId with the key keyVersion, lower-case hex. The raw id is never stored.',
  })
  // Not IsHexadecimal: it also takes a 0x prefix, which the table's CHECK refuses.
  @IsString()
  @Matches(/^[0-9a-f]{64}$/)
  visitorHash: string;

  @ApiProperty({ minimum: 1, description: 'Version of the HMAC key used.' })
  @IsInt()
  @Min(1)
  @Max(32767)
  keyVersion: number;

  @ApiProperty({
    description:
      'The page made the visitorId just now: the browser had none (a new device, or its site data was cleared).',
  })
  @IsBoolean()
  isNewVisitor: boolean;
}
