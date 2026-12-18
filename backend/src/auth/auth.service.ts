import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import argon2 from 'argon2';
import { PrismaService } from '../prisma/prisma.service.js';
import type { LoginDto } from './dto/login.dto.js';
import type { RegisterDto } from './dto/register.dto.js';
import { type IssuedTokens, TokensService } from './tokens.service.js';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: 'CUSTOMER' | 'ORGANIZER' | 'ADMIN';
}

export interface AuthResult extends IssuedTokens {
  user: PublicUser;
}

const publicUserSelect = { id: true, email: true, name: true, role: true } as const;

const isUniqueViolation = (err: unknown): boolean => {
  const e = err as {
    code?: string;
    meta?: { driverAdapterError?: { cause?: { originalCode?: string } } };
  };
  return e?.code === 'P2002' || e?.meta?.driverAdapterError?.cause?.originalCode === '23505';
};

@Injectable()
export class AuthService {
  /** Verified against when the email is unknown so both failure paths cost one argon2 verify. */
  private dummyHash?: Promise<string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokensService,
  ) {}

  async register(dto: RegisterDto): Promise<AuthResult> {
    const passwordHash = await argon2.hash(dto.password, { type: argon2.argon2id });
    let user: PublicUser;
    try {
      // Role is never taken from input: the schema default (CUSTOMER) applies.
      user = await this.prisma.user.create({
        data: { email: dto.email, name: dto.name, passwordHash },
        select: publicUserSelect,
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('Email already registered');
      throw err;
    }
    return { user, ...(await this.tokens.issue(user.id)) };
  }

  async login(dto: LoginDto): Promise<AuthResult> {
    const found = await this.prisma.user.findUnique({ where: { email: dto.email } });
    const hash = found?.passwordHash ?? (await this.getDummyHash());
    const valid = await argon2.verify(hash, dto.password);
    if (!found || !valid) throw new UnauthorizedException('Invalid credentials');

    const user: PublicUser = {
      id: found.id,
      email: found.email,
      name: found.name,
      role: found.role,
    };
    return { user, ...(await this.tokens.issue(user.id)) };
  }

  async me(userId: string): Promise<PublicUser> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: publicUserSelect,
    });
    if (!user) throw new UnauthorizedException('Invalid or expired token');
    return user;
  }

  private getDummyHash(): Promise<string> {
    this.dummyHash ??= argon2.hash('dummy-password-for-timing', { type: argon2.argon2id });
    return this.dummyHash;
  }
}
