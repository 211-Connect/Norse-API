import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/** Pins per request; the pipeline sends one batch per run step chunk. */
export const MAX_PINS = 200;

const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

export class PinCheckPinDto {
  @ApiProperty({ description: 'Echoed on the result.', maxLength: 128 })
  @IsString()
  @MaxLength(128)
  key!: string;

  @ApiProperty({ example: 40.3641 })
  @IsLatitude()
  lat!: number;

  @ApiProperty({ example: -111.7385 })
  @IsLongitude()
  lng!: number;

  @ApiPropertyOptional({
    description:
      'The town the address names, as written. Omitted: no town check.',
    maxLength: 100,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string | null;

  @ApiProperty({ example: 'UT', description: 'Two-letter state code.' })
  @Transform(upper)
  @Matches(/^[A-Z]{2}$/)
  state!: string;

  @ApiPropertyOptional({
    example: '84046',
    description: 'Five-digit ZIP. Omitted: no ZIP check.',
    nullable: true,
  })
  @IsOptional()
  @Matches(/^\d{5}$/)
  zip?: string | null;
}

export class PinCheckRequestDto {
  @ApiProperty({
    example: 10000,
    description:
      'A pin this many metres or less outside a named town counts as near it.',
    minimum: 0,
    maximum: 100000,
  })
  @IsInt()
  @Min(0)
  @Max(100_000)
  town_within_m!: number;

  @ApiProperty({
    example: 1000,
    description:
      'A pin this many metres or less outside its ZIP counts as inside it.',
    minimum: 0,
    maximum: 20000,
  })
  @IsInt()
  @Min(0)
  @Max(20_000)
  zip_within_m!: number;

  @ApiProperty({
    type: () => [PinCheckPinDto],
    minItems: 1,
    maxItems: MAX_PINS,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PINS)
  @ValidateNested({ each: true })
  @Type(() => PinCheckPinDto)
  pins!: PinCheckPinDto[];
}

export class PinCheckTownDto {
  @ApiProperty({
    type: [String],
    example: ['place:4947620'],
    description:
      'Every place in the pin’s state with the town’s name; empty when none is known.',
  })
  ids!: string[];

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description:
      'Whether any of them is within town_within_m; null when ids is empty.',
  })
  within!: boolean | null;
}

export class PinCheckZipDto {
  @ApiProperty({ type: String, nullable: true, example: 'zip:84046' })
  id!: string | null;

  @ApiProperty({ description: 'Whether the index has a shape for the ZIP.' })
  found!: boolean;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description:
      'Whether the pin is within zip_within_m of it; null when not found.',
  })
  within!: boolean | null;
}

export class PinCheckResultDto {
  @ApiProperty()
  key!: string;

  @ApiProperty({ type: () => PinCheckTownDto })
  town!: PinCheckTownDto;

  @ApiProperty({ type: () => PinCheckZipDto })
  zip!: PinCheckZipDto;
}

export class PinCheckResponseDto {
  @ApiProperty({
    type: () => [PinCheckResultDto],
    description: 'One per pin, in order.',
  })
  results!: PinCheckResultDto[];
}
