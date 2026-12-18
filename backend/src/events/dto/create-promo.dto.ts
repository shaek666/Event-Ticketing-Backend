import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDate,
  IsEnum,
  IsInt,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
  ValidateBy,
  ValidateIf,
} from 'class-validator';
import { DiscountType } from '../../generated/prisma/client.js';

/** Skips validation only for undefined, so explicit nulls are rejected (unlike `@IsOptional`). */
const present = (_: unknown, v: unknown) => v !== undefined;

/** PERCENT values are capped at 100. (`@ValidateIf` would switch off every validator on the property.) */
const PercentAtMost100 = () =>
  ValidateBy({
    name: 'percentAtMost100',
    validator: {
      validate: (value: unknown, args) =>
        (args?.object as CreatePromoDto).discountType !== DiscountType.PERCENT ||
        (typeof value === 'number' && value <= 100),
      defaultMessage: () => 'discountValue must not exceed 100 for PERCENT discounts',
    },
  });

export class CreatePromoDto {
  @ApiProperty({
    example: 'EARLY-BIRD_10',
    minLength: 3,
    maxLength: 32,
    pattern: '^[A-Za-z0-9_-]{3,32}$',
    description: 'Case-insensitive; stored upper-cased',
  })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{3,32}$/, {
    message: 'code must be 3-32 characters of letters, digits, "_" or "-"',
  })
  code!: string;

  @ApiProperty({ enum: DiscountType })
  @IsEnum(DiscountType)
  discountType!: DiscountType;

  @ApiProperty({
    minimum: 1,
    maximum: 10_000_000,
    description: 'PERCENT: 1-100. FIXED: amount in minor units (cents), at most 10,000,000',
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000_000)
  @PercentAtMost100()
  discountValue!: number;

  @ApiProperty({
    minimum: 1,
    maximum: 1_000_000,
    description: 'Total redemptions (one per booking)',
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  maxUses!: number;

  @ApiPropertyOptional({ format: 'uuid', description: 'Restrict to one tier of this event' })
  @ValidateIf(present)
  @IsUUID()
  tierId?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  @ValidateIf(present)
  @Type(() => Date)
  @IsDate()
  validFrom?: Date;

  @ApiPropertyOptional({
    type: String,
    format: 'date-time',
    description: 'Must be after validFrom when both are given',
  })
  @ValidateIf(present)
  @Type(() => Date)
  @IsDate()
  validUntil?: Date;
}
