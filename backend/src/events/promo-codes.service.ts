import {
  ConflictException,
  Injectable,
  BadRequestException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { AuthUser } from '../common/auth-user.js';
import { EventStatus, Prisma, type PromoCode } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CreatePromoDto } from './dto/create-promo.dto.js';
import { EventsService } from './events.service.js';

export type PromoView = PromoCode & { remaining: number };

const isUniqueViolation = (err: unknown): boolean => {
  const e = err as {
    code?: string;
    meta?: { driverAdapterError?: { cause?: { originalCode?: string } } };
  };
  return e?.code === 'P2002' || e?.meta?.driverAdapterError?.cause?.originalCode === '23505';
};

const withRemaining = (p: PromoCode): PromoView => ({
  ...p,
  remaining: Math.max(0, p.maxUses - p.usedCount),
});

@Injectable()
export class PromoCodesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
  ) {}

  async create(user: AuthUser, eventId: string, dto: CreatePromoDto): Promise<PromoView> {
    if (dto.validFrom && dto.validUntil && dto.validFrom.getTime() >= dto.validUntil.getTime()) {
      throw new BadRequestException('validFrom must be before validUntil');
    }
    const event = await this.events.getEventOrThrow(eventId);
    this.events.assertOwner(event, user);
    if (event.status === EventStatus.CANCELLED) {
      throw new UnprocessableEntityException('Cannot add promo codes to a cancelled event');
    }
    if (dto.tierId) {
      const tier = await this.prisma.ticketTier.findFirst({
        where: { id: dto.tierId, eventId },
        select: { id: true },
      });
      if (!tier) throw new UnprocessableEntityException('tierId does not belong to this event');
    }
    try {
      const promo = await this.prisma.promoCode.create({
        data: {
          eventId,
          tierId: dto.tierId ?? null,
          code: dto.code.toUpperCase(),
          discountType: dto.discountType,
          discountValue: dto.discountValue,
          maxUses: dto.maxUses,
          validFrom: dto.validFrom ?? null,
          validUntil: dto.validUntil ?? null,
        },
      });
      return withRemaining(promo);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException('Promo code already exists for this event');
      }
      throw err;
    }
  }

  async list(user: AuthUser, eventId: string): Promise<PromoView[]> {
    const event = await this.events.getEventOrThrow(eventId);
    this.events.assertOwner(event, user);
    const promos = await this.prisma.promoCode.findMany({
      where: { eventId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return promos.map(withRemaining);
  }

  /**
   * Resolves a code for a booking or throws 422 `Invalid promo code` (unknown, wrong tier, outside
   * the validity window). Does NOT check usage: the caller claims a use atomically
   * (`UPDATE ... WHERE used_count < max_uses`). Pass `tx` to run inside the caller's transaction.
   */
  async findApplicable(
    eventId: string,
    code: string,
    tierId: string,
    now: Date,
    tx?: Prisma.TransactionClient,
  ): Promise<PromoCode> {
    const db = tx ?? this.prisma;
    const promo = await db.promoCode.findUnique({
      where: { eventId_code: { eventId, code: code.trim().toUpperCase() } },
    });
    if (
      !promo ||
      (promo.tierId !== null && promo.tierId !== tierId) ||
      (promo.validFrom !== null && now < promo.validFrom) ||
      (promo.validUntil !== null && now > promo.validUntil)
    ) {
      throw new UnprocessableEntityException('Invalid promo code');
    }
    return promo;
  }
}
