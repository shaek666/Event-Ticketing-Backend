import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ENV, type Env } from '../config/env.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
}

export interface RotatedTokens extends IssuedTokens {
  userId: string;
}

const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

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
  async issue(
    userId: string,
    familyId?: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<IssuedTokens> {
    // Role is read fresh so a refresh always reflects the user's current role.
    const { role } = await db.user.findUniqueOrThrow({
      where: { id: userId },
      select: { role: true },
    });
    const refreshToken = randomBytes(32).toString('base64url');
    const [accessToken] = await Promise.all([
      this.jwt.signAsync({ sub: userId, role }),
      db.refreshToken.create({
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

  /**
   * Exchanges a refresh token for a new pair in the same family. The old token is revoked with a
   * conditional update inside the transaction; losing that race (count 0) is treated as reuse.
   * Reuse revokes the whole family AFTER the transaction so the revoke survives the 401.
   */
  async rotate(rawRefresh: string): Promise<RotatedTokens> {
    const row = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: sha256Hex(rawRefresh) },
    });
    if (!row) throw new UnauthorizedException('Invalid refresh token');
    if (row.revokedAt) {
      await this.revokeFamily(row.familyId);
      throw new UnauthorizedException('Invalid refresh token');
    }
    if (row.expiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const issued = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.refreshToken.updateMany({
        where: { id: row.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (count === 0) return null;
      return this.issue(row.userId, row.familyId, tx);
    });
    if (!issued) {
      await this.revokeFamily(row.familyId);
      throw new UnauthorizedException('Invalid refresh token');
    }
    return { ...issued, userId: row.userId };
  }

  /** Logout: revokes every token in the family of `rawRefresh`. Unknown tokens are a no-op. */
  async revokeFamilyByToken(rawRefresh: string): Promise<void> {
    const row = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: sha256Hex(rawRefresh) },
      select: { familyId: true },
    });
    if (row) await this.revokeFamily(row.familyId);
  }

  /** Deletes tokens that expired or were revoked more than 7 days ago. */
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async purgeStale(): Promise<number> {
    const cutoff = new Date(Date.now() - STALE_AFTER_MS);
    const { count } = await this.prisma.refreshToken.deleteMany({
      where: { OR: [{ expiresAt: { lt: cutoff } }, { revokedAt: { lt: cutoff } }] },
    });
    return count;
  }

  private revokeFamily(familyId: string) {
    return this.prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  get refreshTtlMs(): number {
    return this.env.REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000;
  }
}
