import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsString, IsUUID, Matches, Max, Min, ValidateIf } from 'class-validator';

/** Skips validation only for undefined, so explicit nulls are rejected (unlike `@IsOptional`). */
const present = (_: unknown, v: unknown) => v !== undefined;

export class CreateBookingDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  tierId!: string;

  @ApiProperty({ minimum: 1, maximum: 10, example: 2 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  quantity!: number;

  @ApiPropertyOptional({
    example: 'SAVE20',
    pattern: '^[A-Za-z0-9_-]{3,32}$',
    description: 'Case-insensitive',
  })
  @ValidateIf(present)
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{3,32}$/, {
    message: 'promoCode must be 3-32 characters of letters, digits, "_" or "-"',
  })
  promoCode?: string;
}
