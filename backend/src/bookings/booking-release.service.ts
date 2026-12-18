import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { BookingStatus, type Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { InventoryRepository } from './inventory.repository.js';

export type ReleaseTarget = typeof BookingStatus.EXPIRED | typeof BookingStatus.CANCELLED;

export interface ReleaseOptions {
  /** Only release when `expiresAt` has passed (the expiry job and sweeper set this). */
  requireExpired?: boolean;
}

/**
 * Ends a PENDING hold and gives its seats and promo use back. The status change is a conditional
 * update on `status = PENDING`, so whichever caller gets there first (expiry job, sweeper, cancel,
 * or a rebooking) releases the counters and every later call is a no-op returning false.
 */
@Injectable()
export class BookingReleaseService {
  private readonly logger = new Logger(BookingReleaseService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryRepository,
  ) {}

  release(bookingId: string, to: ReleaseTarget, opts: ReleaseOptions = {}): Promise<boolean> {
    return this.prisma.$transaction((tx) => this.releaseInTx(tx, bookingId, to, opts));
  }

  async releaseInTx(
    tx: Prisma.TransactionClient,
    bookingId: string,
    to: ReleaseTarget,
    opts: ReleaseOptions = {},
  ): Promise<boolean> {
    const now = new Date();
    const { count } = await tx.booking.updateMany({
      where: {
        id: bookingId,
        status: BookingStatus.PENDING,
        ...(opts.requireExpired && { expiresAt: { lte: now } }),
      },
      data: { status: to, cancelledAt: to === BookingStatus.CANCELLED ? now : undefined },
    });
    if (count === 0) return false;

    const booking = await tx.booking.findUniqueOrThrow({
      where: { id: bookingId },
      select: { tierId: true, quantity: true, promoCodeId: true },
    });
    // Global lock order is event -> promo -> tier (same as booking create), so the two never deadlock.
    if (booking.promoCodeId && !(await this.inventory.releasePromo(tx, booking.promoCodeId))) {
      this.logger.error(
        `Booking ${bookingId}: promo ${booking.promoCodeId} has no use to give back; release rolled back`,
      );
      throw new InternalServerErrorException('Promo counters are inconsistent');
    }
    if (!(await this.inventory.releaseSeats(tx, booking.tierId, booking.quantity))) {
      this.logger.error(
        `Booking ${bookingId}: tier ${booking.tierId} has fewer than ${booking.quantity} reserved seats; release rolled back`,
      );
      throw new InternalServerErrorException('Inventory counters are inconsistent');
    }
    return true;
  }
}
