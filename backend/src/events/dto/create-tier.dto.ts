import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsString, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { present } from '../../common/validation.js';

export class CreateTierDto {
  @ApiProperty({ example: 'VIP', minLength: 1, maxLength: 80 })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @ApiProperty({
    minimum: 0,
    maximum: 10_000_000,
    description: 'Price in minor units (cents); capped so 10 tickets fit an int4 total',
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  priceCents!: number;

  @ApiProperty({ minimum: 1, maximum: 100000 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  capacity!: number;
}

export class UpdateTierDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 80 })
  @ValidateIf(present)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional({ minimum: 0, maximum: 10_000_000 })
  @ValidateIf(present)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  priceCents?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 100000,
    description: 'Cannot go below sold + reserved',
  })
  @ValidateIf(present)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  capacity?: number;
}
