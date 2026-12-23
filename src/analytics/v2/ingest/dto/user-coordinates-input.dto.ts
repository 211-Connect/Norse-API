import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsNumber,
  IsOptional,
} from 'class-validator';

/**
 * The visitor's location on a browser event as Norse posts it, checked apart
 * from the event itself (the stored event has `userPlace` instead).
 */
export class UserCoordinatesInputDto {
  @ApiPropertyOptional({
    type: [Number],
    nullable: true,
    description:
      '`[longitude, latitude]` of the visitor, from the `user-coords` cookie (rounded to about 1 km by the browser); used for `userPlace`, never stored. Left out or null when the visitor shared no location.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @IsNumber({ allowNaN: false, allowInfinity: false }, { each: true })
  userCoordinates?: number[] | null;
}
