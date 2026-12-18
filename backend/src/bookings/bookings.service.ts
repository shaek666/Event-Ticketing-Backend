import {
  BadRequestException,
  ConflictException,
  GoneException,
  Inject,
  InternalServerErrorException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { AuthUser } from '../common/auth-user.js';
import { ENV, holdTtlMs, type Env } from '../config/env.js';
import { applyDiscount } from '../domain/money.js';
import { calculateRefund } from '../domain/refund-policy.js';
import { PromoCodesService } from '../events/promo-codes.service.js';
import { ExpiryQueue } from '../expiry/expiry.queue.js';
import {
  BookingStatus,
  EventStatus,
  Prisma,
  Role,
  type Payment,
  type PromoCode,
} from '../generated/prisma/client.js';
import { isRetryableTxError, isTxTimeout, isUniqueViolation } from '../prisma/prisma-errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BookingReleaseService } from './booking-release.service.js';
import {
  toBookingDetailView,
  toBookingView,
  type BookingDetailView,
  type BookingPage,
  type BookingView,
  type RefundQuoteView,
} from './booking.view.js';
import { AlreadyPaidException } from './already-paid.exception.js';
import type { ListBookingsQuery } from './dto/list-bookings.query.dto.js';
import type { CreateBookingDto } from './dto/create-booking.dto.js';
import { InventoryRepository } from './inventory.repository.js';

const DUPLICATE_HOLD = 'You already have a pending booking for this event';
const BUSY = 'Booking is busy, please retry';
const KEY_REUSED = 'Idempotency-Key already used for another booking';
const NOT_REFUNDABLE_WINDOW = 'Not refundable within 48 hours of the event';
const ONLY_PAID_REFUNDABLE = 'Only paid bookings can be refunded';
const NOT_REFUNDABLE = 'Booking is not refundable';
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,128}$/;

export interface PaymentView {
  id: string;
  amountCents: number;
  createdAt: Date;
}
export interface PayResult {
  booking: BookingView;
  payment: PaymentView;
}
const DETAIL_INCLUDE = {
  promoCode: { select: { code: true } },
  event: { select: { id: true, title: true, startsAt: true, venue: true } },
  tier: { select: { id: true, name: true } },
} satisfies Prisma.BookingInclude;
/** Extra attempts after a deadlock or serialization failure. */
const TX_RETRIES = 2;

function toPaymentView(p: Payment): PaymentView {
  return { id: p.id, amountCents: p.amountCents, createdAt: p.createdAt };
}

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
   * Mock payment. Idempotent per (user, Idempotency-Key): replaying a key returns the original
   * result. The conditional PENDING -> PAID update is the guard against double payment and
   * against paying an expired hold; the event row is locked FOR SHARE first (event -> tier order).
   */
  async pay(user: AuthUser, bookingId: string, key: string | undefined): Promise<PayResult> {
    if (key === undefined || !IDEMPOTENCY_KEY.test(key)) {
      throw new BadRequestException(
        'Idempotency-Key header is required (8-128 characters: letters, digits, _ or -)',
      );
    }
    const replay = await this.findReplay(user.id, key, bookingId);
    if (replay) return replay;

    let result: PayResult;
    try {
      result = await this.withTxRetry(() =>
        this.prisma.$transaction((tx) => this.payInTx(tx, user, bookingId, key)),
      );
    } catch (err) {
      // A concurrent request with the same key won the race (unique violation, or the booking
      // is already PAID by it): answer with its payment. A different key stays a 409.
      const raced = isUniqueViolation(err) || err instanceof AlreadyPaidException;
      const winner = raced ? await this.findReplay(user.id, key, bookingId) : null;
      if (winner) return winner;
      // The key's payment row belongs to a request for another booking.
      if (isUniqueViolation(err)) throw new ConflictException(KEY_REUSED);
      throw err;
    }

    try {
      await this.expiry.cancel(bookingId);
    } catch (err) {
      this.logger.warn(
        `Could not cancel expiry job for booking ${bookingId}: ${(err as Error).message}`,
      );
    }
    return result;
  }

  private async findReplay(
    userId: string,
    key: string,
    bookingId: string,
  ): Promise<PayResult | null> {
    const payment = await this.prisma.payment.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey: key } },
      include: { booking: { include: { promoCode: { select: { code: true } } } } },
    });
    if (!payment) return null;
    if (payment.bookingId !== bookingId) throw new ConflictException(KEY_REUSED);
    return { booking: toBookingView(payment.booking), payment: toPaymentView(payment) };
  }

  private async payInTx(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    bookingId: string,
    key: string,
  ): Promise<PayResult> {
    const ref = await tx.booking.findFirst({
      where: { id: bookingId, userId: user.id },
      select: { eventId: true, tierId: true, quantity: true, totalCents: true },
    });
    if (!ref) throw new NotFoundException('Booking not found');

    const rows = await tx.$queryRaw<{ status: EventStatus }[]>`
      SELECT status FROM events WHERE id = ${ref.eventId}::uuid FOR SHARE`;
    if (rows[0]?.status !== EventStatus.PUBLISHED) {
      throw new UnprocessableEntityException('Event is no longer available');
    }

    const now = new Date();
    const { count } = await tx.booking.updateMany({
      where: {
        id: bookingId,
        userId: user.id,
        status: BookingStatus.PENDING,
        expiresAt: { gt: now },
      },
      data: { status: BookingStatus.PAID, paidAt: now },
    });
    if (count === 0) {
      const current = await tx.booking.findFirst({
        where: { id: bookingId, userId: user.id },
        select: { status: true },
      });
      if (!current) throw new NotFoundException('Booking not found');
      switch (current.status) {
        case BookingStatus.PAID:
          throw new AlreadyPaidException();
        case BookingStatus.PENDING:
        case BookingStatus.EXPIRED:
          throw new GoneException('Reservation expired');
        default:
          throw new ConflictException('Booking is not payable');
      }
    }

    if (!(await this.inventory.commitSeats(tx, ref.tierId, ref.quantity))) {
      this.logger.error(`Inventory invariant broken paying booking ${bookingId}`);
      throw new InternalServerErrorException('Inventory is inconsistent');
    }
    const payment = await tx.payment.create({
      data: {
        bookingId,
        userId: user.id,
        amountCents: ref.totalCents,
        idempotencyKey: key,
      },
    });
    const booking = await tx.booking.findUniqueOrThrow({
      where: { id: bookingId },
      include: { promoCode: { select: { code: true } } },
    });
    return { booking: toBookingView(booking), payment: toPaymentView(payment) };
  }

  /** Cancels the caller's PENDING hold: seats and promo use go back. */
  async cancel(user: AuthUser, bookingId: string): Promise<BookingView> {
    const owned = await this.prisma.booking.findFirst({
      where: { id: bookingId, userId: user.id },
      select: { id: true },
    });
    if (!owned) throw new NotFoundException('Booking not found');
    if (!(await this.releases.release(bookingId, BookingStatus.CANCELLED))) {
      throw new ConflictException('Only pending bookings can be cancelled');
    }
    try {
      await this.expiry.cancel(bookingId);
    } catch (err) {
      this.logger.warn(
        `Could not cancel expiry job for booking ${bookingId}: ${(err as Error).message}`,
      );
    }
    const booking = await this.prisma.booking.findUniqueOrThrow({
      where: { id: bookingId },
      include: { promoCode: { select: { code: true } } },
    });
    return toBookingView(booking);
  }

  async refundQuote(user: AuthUser, bookingId: string): Promise<RefundQuoteView> {
    const now = new Date();
    const booking = await this.prisma.booking.findFirst({
      where: { id: bookingId, userId: user.id },
      select: { status: true, totalCents: true, event: { select: { startsAt: true } } },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    if (booking.status !== BookingStatus.PAID) {
      return { refundable: false, percent: 0, refundCents: 0, reason: ONLY_PAID_REFUNDABLE };
    }
    const { percent, refundCents } = calculateRefund(
      booking.totalCents,
      booking.event.startsAt,
      now,
    );
    return percent === 0
      ? { refundable: false, percent, refundCents, reason: NOT_REFUNDABLE_WINDOW }
      : { refundable: true, percent, refundCents };
  }

  /**
   * Customer refund. Lock order event (FOR SHARE, so it serializes with an event cancel) -> booking
   * -> tier. The conditional PAID -> REFUNDED update lets exactly one of two concurrent refunds win.
   * The promo use is deliberately not given back.
   */
  async refund(user: AuthUser, bookingId: string): Promise<BookingView> {
    return this.withTxRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const now = new Date();
        const booking = await tx.booking.findFirst({
          where: { id: bookingId, userId: user.id },
          select: {
            eventId: true,
            tierId: true,
            quantity: true,
            totalCents: true,
            status: true,
            event: { select: { startsAt: true } },
          },
        });
        if (!booking) throw new NotFoundException('Booking not found');
        await tx.$queryRaw`SELECT id FROM events WHERE id = ${booking.eventId}::uuid FOR SHARE`;
        if (booking.status !== BookingStatus.PAID) {
          throw new ConflictException(NOT_REFUNDABLE);
        }

        const { percent, refundCents } = calculateRefund(
          booking.totalCents,
          booking.event.startsAt,
          now,
        );
        if (percent === 0) throw new UnprocessableEntityException(NOT_REFUNDABLE_WINDOW);

        const { count } = await tx.booking.updateMany({
          where: { id: bookingId, userId: user.id, status: BookingStatus.PAID },
          data: {
            status: BookingStatus.REFUNDED,
            refundCents,
            refundedAt: now,
            refundReason: 'CUSTOMER',
          },
        });
        if (count === 0) throw new ConflictException(NOT_REFUNDABLE);

        if (!(await this.inventory.returnSoldSeats(tx, booking.tierId, booking.quantity))) {
          this.logger.error(`Inventory invariant broken refunding booking ${bookingId}`);
          throw new InternalServerErrorException('Inventory is inconsistent');
        }
        const updated = await tx.booking.findUniqueOrThrow({
          where: { id: bookingId },
          include: { promoCode: { select: { code: true } } },
        });
        return toBookingView(updated);
      }),
    );
  }

  async listMine(user: AuthUser, q: ListBookingsQuery): Promise<BookingPage> {
    const where = { userId: user.id, ...(q.status && { status: q.status }) };
    const [rows, total] = await Promise.all([
      this.prisma.booking.findMany({
        where,
        include: DETAIL_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.limit,
        take: q.limit,
      }),
      this.prisma.booking.count({ where }),
    ]);
    return { items: rows.map(toBookingDetailView), page: q.page, limit: q.limit, total };
  }

  /** The owner or an ADMIN; anyone else gets 404 so existence is not leaked. */
  async getOne(user: AuthUser, bookingId: string): Promise<BookingDetailView> {
    const row = await this.prisma.booking.findFirst({
      where: { id: bookingId, ...(user.role === Role.ADMIN ? {} : { userId: user.id }) },
      include: DETAIL_INCLUDE,
    });
    if (!row) throw new NotFoundException('Booking not found');
    return toBookingDetailView(row);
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
          this.logger.warn(`Transaction aborted (attempt ${attempt + 1}), retrying`);
          await new Promise((r) => setTimeout(r, 20 + Math.random() * 60));
          continue;
        }
        if (isRetryableTxError(err) || isTxTimeout(err)) {
          this.logger.warn(`Transaction gave up: ${(err as Error).message}`);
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
