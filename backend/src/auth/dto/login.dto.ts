import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsString, MaxLength } from 'class-validator';
import { normalizeEmail } from './register.dto.js';

export class LoginDto {
  @ApiProperty({ example: 'ada@example.com' })
  @Transform(normalizeEmail)
  @IsEmail()
  @MaxLength(254)
  email!: string;

  // Upper bound only: bounds argon2 work on junk input without leaking policy on login.
  @ApiProperty()
  @IsString()
  @MaxLength(128)
  password!: string;
}
