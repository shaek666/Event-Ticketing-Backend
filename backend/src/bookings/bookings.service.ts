import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { AuthUser } from '../common/auth-user.js';
import { ENV, holdTtlMs, type Env } from '../config/env.js';
import { applyDiscount } from '../domain/money.js';
import { PromoCodesService } from '../events/promo-codes.service.js';
import { ExpiryQueue } from '../expiry/expiry.queue.js';
import { BookingStatus, EventStatus, Prisma, type PromoCode } from '../generated/prisma/client.js';
import { isRetryableTxError, isTxTimeout, isUniqueViolation } from '../prisma/prisma-errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BookingReleaseService } from './booking-release.service.js';
import { toBookingView, type BookingView } from './booking.view.js';
import type { CreateBookingDto } from './dto/create-booking.dto.js';
import { InventoryRepository } from './inventory.repository.js';

const DUPLICATE_HOLD = 'You already have a pending booking for this event';
const BUSY = 'Booking is busy, please retry';
/** Extra attempts after a deadlock or serialization failure. */
const TX_RETRIES = 2;

@Injectable()
export class BookingsService {
  private readonly logger = new Logger(BookingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryRepository,
    private readonly promos: PromoCodesService,
    private readonly expiry: ExpiryQueue,
    private readonly releases: BookingReleaseService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * Places a PENDING hold in one transaction: lock the event (shared), claim the promo use,
   * reserve the seats, insert the booking. Any failure rolls back every counter change.
   */
  async create(user: AuthUser, dto: CreateBookingDto): Promise<BookingView> {
    const tierRef = await this.prisma.ticketTier.findUnique({
      where: { id: dto.tierId },
      select: { eventId: true },
    });
    if (!tierRef) throw new NotFoundException('Ticket tier not found');

    // Fast path only: the partial unique index is the real guard when two requests race.
    // The caller's own hold that expired but was not swept yet is released here, not a 409.
    const pending = await this.prisma.booking.findFirst({
      where: { userId: user.id, eventId: tierRef.eventId, status: BookingStatus.PENDING },
      select: { id: true, expiresAt: true },
    });
    if (pending) {
      if (pending.expiresAt > new Date()) throw new ConflictException(DUPLICATE_HOLD);
      await this.releases.release(pending.id, BookingStatus.EXPIRED, { requireExpired: true });
    }

    const booking = await this.withTxRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const now = new Date();
        await this.lockBookableEvent(tx, tierRef.eventId, now);
        const tier = await tx.ticketTier.findUnique({ where: { id: dto.tierId } });
        if (!tier) throw new NotFoundException('Ticket tier not found');

        let promo: PromoCode | null = null;
        if (dto.promoCode !== undefined) {
          promo = await this.promos.findApplicable(tier.eventId, dto.promoCode, tier.id, now, tx);
          if (!(await this.inventory.claimPromo(tx, promo.id))) {
            throw new ConflictException('Promo code usage limit reached');
          }
        }
        if (!(await this.inventory.reserveSeats(tx, tier.id, dto.quantity))) {
          throw new ConflictException('Not enough tickets available');
        }

        const { discountCents, totalCents } = applyDiscount(tier.priceCents * dto.quantity, promo);
        try {
          return await tx.booking.create({
            data: {
              userId: user.id,
              eventId: tier.eventId,
              tierId: tier.id,
              promoCodeId: promo?.id ?? null,
              quantity: dto.quantity,
              unitPriceCents: tier.priceCents,
              discountCents,
              totalCents,
              status: BookingStatus.PENDING,
              expiresAt: new Date(now.getTime() + holdTtlMs(this.env)),
            },
            include: { promoCode: { select: { code: true } } },
          });
        } catch (err) {
          if (isUniqueViolation(err)) throw new ConflictException(DUPLICATE_HOLD);
          throw err;
        }
      }),
    );

    try {
      await this.expiry.schedule(booking.id, booking.expiresAt);
    } catch (err) {
      // The sweeper still releases the hold on time-ish; never fail a committed booking.
      this.logger.warn(
        `Could not schedule expiry for booking ${booking.id}: ${(err as Error).message}`,
      );
    }
    return toBookingView(booking);
  }

  /**
   * Re-runs a transaction Postgres aborted as a deadlock victim or for a serialization failure
   * (a short jittered pause first), and maps exhausted retries or a transaction timeout to 503.
   */
  private async withTxRetry<T>(run: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await run();
      } catch (err) {
        if (isRetryableTxError(err) && attempt < TX_RETRIES) {
          this.logger.warn(`Booking transaction aborted (attempt ${attempt + 1}), retrying`);
          await new Promise((r) => setTimeout(r, 20 + Math.random() * 60));
          continue;
        }
        if (isRetryableTxError(err) || isTxTimeout(err)) {
          this.logger.warn(`Booking transaction gave up: ${(err as Error).message}`);
          throw new ServiceUnavailableException(BUSY);
        }
        throw err;
      }
    }
  }

  /**
   * FOR SHARE: concurrent bookings proceed together, but an event cancel (FOR UPDATE) waits for
   * them, and they wait for it, so no hold is created on an event being cancelled.
   */
  private async lockBookableEvent(
    tx: Prisma.TransactionClient,
    eventId: string,
    now: Date,
  ): Promise<void> {
    const rows = await tx.$queryRaw<{ status: EventStatus; starts_at: Date }[]>`
      SELECT status, starts_at FROM events WHERE id = ${eventId}::uuid FOR SHARE`;
    const event = rows[0];
    if (!event || event.status !== EventStatus.PUBLISHED || event.starts_at <= now) {
      throw new UnprocessableEntityException('Event is not available for booking');
    }
  }
}
