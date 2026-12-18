import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';

/**
 * Every inventory and promo counter change is one conditional UPDATE. Postgres row-locks the row
 * and re-evaluates the WHERE clause against the latest committed version, so concurrent callers
 * can never push a counter past its limit. Each method returns false when the guard did not match.
 * The CHECK constraints on ticket_tiers and promo_codes are the second line of defence.
 */
@Injectable()
export class InventoryRepository {
  async reserveSeats(tx: Prisma.TransactionClient, tierId: string, qty: number): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE ticket_tiers
      SET reserved = reserved + ${qty}
      WHERE id = ${tierId}::uuid AND sold + reserved + ${qty} <= capacity
      RETURNING id`;
    return rows.length === 1;
  }

  async releaseSeats(tx: Prisma.TransactionClient, tierId: string, qty: number): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE ticket_tiers
      SET reserved = reserved - ${qty}
      WHERE id = ${tierId}::uuid AND reserved >= ${qty}
      RETURNING id`;
    return rows.length === 1;
  }

  /** Turns held seats into sold seats (on payment). */
  async commitSeats(tx: Prisma.TransactionClient, tierId: string, qty: number): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE ticket_tiers
      SET reserved = reserved - ${qty}, sold = sold + ${qty}
      WHERE id = ${tierId}::uuid AND reserved >= ${qty}
      RETURNING id`;
    return rows.length === 1;
  }

  /** Puts sold seats back on sale (on refund). */
  async returnSoldSeats(
    tx: Prisma.TransactionClient,
    tierId: string,
    qty: number,
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE ticket_tiers
      SET sold = sold - ${qty}
      WHERE id = ${tierId}::uuid AND sold >= ${qty}
      RETURNING id`;
    return rows.length === 1;
  }

  async claimPromo(tx: Prisma.TransactionClient, promoId: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE promo_codes
      SET used_count = used_count + 1
      WHERE id = ${promoId}::uuid AND used_count < max_uses
      RETURNING id`;
    return rows.length === 1;
  }

  async releasePromo(tx: Prisma.TransactionClient, promoId: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE promo_codes
      SET used_count = used_count - 1
      WHERE id = ${promoId}::uuid AND used_count > 0
      RETURNING id`;
    return rows.length === 1;
  }
}
