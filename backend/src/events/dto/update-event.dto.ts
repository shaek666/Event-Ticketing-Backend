import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDate,
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

/** Skips validation only for undefined. `@ValidateIf(v !== undefined)` (unlike `@IsOptional`) rejects explicit nulls. */
const present = (_: unknown, v: unknown) => v !== undefined;

/** All fields optional. venueCapacity and startsAt are only editable while the event is DRAFT. */
export class UpdateEventDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 200 })
  @ValidateIf(present)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ maxLength: 5000 })
  @ValidateIf(present)
  @IsString()
  @MaxLength(5000)
  description?: string;

  @ApiPropertyOptional({ minLength: 1, maxLength: 200 })
  @ValidateIf(present)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  venue?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100000 })
  @ValidateIf(present)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  venueCapacity?: number;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  @ValidateIf(present)
  @Type(() => Date)
  @IsDate()
  startsAt?: Date;
}
