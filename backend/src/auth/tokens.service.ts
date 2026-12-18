import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';

export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
}

export const sha256Hex = (value: string): string =>
  createHash('sha256').update(value).digest('hex');

@Injectable()
export class TokensService {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * Issues an access JWT plus a new opaque refresh token (only its SHA-256 is stored).
   * Pass `familyId` when rotating so the new token joins the existing family.
   */
  async issue(userId: string, familyId?: string): Promise<IssuedTokens> {
    // Role is read fresh so a refresh always reflects the user's current role.
    const { role } = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { role: true },
    });
    const refreshToken = randomBytes(32).toString('base64url');
    const [accessToken] = await Promise.all([
      this.jwt.signAsync({ sub: userId, role }),
      this.prisma.refreshToken.create({
        data: {
          userId,
          familyId: familyId ?? randomUUID(),
          tokenHash: sha256Hex(refreshToken),
          expiresAt: new Date(Date.now() + this.refreshTtlMs),
        },
      }),
    ]);
    return { accessToken, refreshToken };
  }

  get refreshTtlMs(): number {
    return this.env.REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000;
  }
}
