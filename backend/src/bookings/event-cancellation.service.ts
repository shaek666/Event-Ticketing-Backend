import {
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import type { AuthUser } from '../common/auth-user.js';
import { EventsService } from '../events/events.service.js';
import { ExpiryQueue } from '../expiry/expiry.queue.js';
import { BookingStatus, EventStatus, type Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { withTxRetry } from '../prisma/tx-retry.js';
import { BookingReleaseService } from './booking-release.service.js';
import { InventoryRepository } from './inventory.repository.js';

export const EVENT_CANCELLED_REASON = 'EVENT_CANCELLED';

export class EventCancellationView {
  @ApiProperty({ description: 'PAID bookings refunded in full', example: 2 })
  refunded!: number;

  @ApiProperty({
    description: 'PENDING holds cancelled (seats and promo use returned)',
    example: 1,
  })
  cancelledHolds!: number;
}

/**
 * Cancels an event and settles its bookings in one transaction. The event row is locked
 * FOR UPDATE first: book, pay and refund hold it FOR SHARE, so an in-flight one finishes before
 * the cancel reads the bookings, and any that starts later sees CANCELLED.
 */
@Injectable()
export class EventCancellationService {
  private readonly logger = new Logger(EventCancellationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly releases: BookingReleaseService,
    private readonly inventory: InventoryRepository,
    private readonly expiry: ExpiryQueue,
  ) {}

  async cancel(user: AuthUser, eventId: string): Promise<EventCancellationView> {
    // Ownership never changes, so it is checked before taking the lock.
    this.events.assertOwner(await this.events.getEventOrThrow(eventId), user);

    const { refunded, cancelledHoldIds } = await withTxRetry(
      () => this.prisma.$transaction((tx) => this.cancelInTx(tx, eventId), { timeout: 30_000 }),
      this.logger,
      'Event cancellation is busy, please retry',
    );

    for (const id of cancelledHoldIds) {
      try {
        await this.expiry.cancel(id);
      } catch (err) {
        this.logger.warn(
          `Could not cancel expiry job for booking ${id}: ${(err as Error).message}`,
        );
      }
    }
    return { refunded, cancelledHolds: cancelledHoldIds.length };
  }

  private async cancelInTx(
    tx: Prisma.TransactionClient,
    eventId: string,
  ): Promise<{ refunded: number; cancelledHoldIds: string[] }> {
    const rows = await tx.$queryRaw<{ status: EventStatus }[]>`
      SELECT status FROM events WHERE id = ${eventId}::uuid FOR UPDATE`;
    const event = rows[0];
    if (!event) throw new NotFoundException('Event not found');
    if (event.status === EventStatus.CANCELLED) {
      throw new ConflictException('Event is already cancelled');
    }
    await tx.event.update({ where: { id: eventId }, data: { status: EventStatus.CANCELLED } });

    // Hold every booking lock before any promo/tier lock, so no releaser can wait on us while holding a booking.
    const pending = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM bookings
      WHERE event_id = ${eventId}::uuid AND status = 'PENDING'
      ORDER BY id FOR UPDATE`;
    const cancelledHoldIds: string[] = [];
    for (const { id } of pending) {
      if (await this.releases.releaseInTx(tx, id, BookingStatus.CANCELLED)) {
        cancelledHoldIds.push(id);
      }
    }

    // Full refunds, set-based. The promo use is not given back, the same as a customer refund.
    const refundedRows = await tx.$queryRaw<{ tier_id: string; quantity: number }[]>`
      UPDATE bookings
      SET status = 'REFUNDED', refund_cents = total_cents, refunded_at = now(),
          refund_reason = ${EVENT_CANCELLED_REASON}
      WHERE event_id = ${eventId}::uuid AND status = 'PAID'
      RETURNING tier_id, quantity`;

    const soldByTier = new Map<string, number>();
    for (const r of refundedRows) {
      soldByTier.set(r.tier_id, (soldByTier.get(r.tier_id) ?? 0) + r.quantity);
    }
    for (const tierId of [...soldByTier.keys()].sort()) {
      const qty = soldByTier.get(tierId)!;
      if (!(await this.inventory.returnSoldSeats(tx, tierId, qty))) {
        this.logger.error(
          `Event ${eventId}: tier ${tierId} has fewer than ${qty} sold seats to return; cancel rolled back`,
        );
        throw new InternalServerErrorException('Inventory counters are inconsistent');
      }
    }
    return { refunded: refundedRows.length, cancelledHoldIds };
  }
}
