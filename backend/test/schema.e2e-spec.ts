import { loadEnv } from '../src/config/env.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { resetDb } from './helpers/db.js';

/** Postgres SQLSTATE behind a Prisma error (Prisma wraps it: P2039 for CHECK, P2002 for unique, P2010 for raw). */
async function failureCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (e) {
    const err = e as {
      code?: string;
      meta?: { driverAdapterError?: { cause?: { originalCode?: string; code?: string } } };
    };
    const cause = err.meta?.driverAdapterError?.cause;
    return cause?.originalCode ?? cause?.code ?? err.code;
  }
}

describe('schema invariants (e2e)', () => {
  const prisma = new PrismaService(loadEnv(process.env));

  async function seed() {
    const user = await prisma.user.create({
      data: { email: 'a@example.com', passwordHash: 'x', name: 'A' },
    });
    const event = await prisma.event.create({
      data: {
        organizerId: user.id,
        title: 'T',
        description: 'D',
        venue: 'V',
        venueCapacity: 100,
        startsAt: new Date(Date.now() + 86_400_000),
      },
    });
    const tier = await prisma.ticketTier.create({
      data: { eventId: event.id, name: 'VIP', priceCents: 1000, capacity: 10 },
    });
    return { user, event, tier };
  }

  const bookingData = (s: Awaited<ReturnType<typeof seed>>) => ({
    userId: s.user.id,
    eventId: s.event.id,
    tierId: s.tier.id,
    quantity: 1,
    unitPriceCents: 1000,
    discountCents: 0,
    totalCents: 1000,
    expiresAt: new Date(Date.now() + 600_000),
  });

  beforeAll(() => prisma.$connect());
  beforeEach(() => resetDb(prisma));
  afterAll(() => prisma.$disconnect());

  it('rejects sold beyond capacity (CHECK violation 23514)', async () => {
    const { tier } = await seed();
    const code = await failureCode(
      prisma.ticketTier.update({ where: { id: tier.id }, data: { sold: tier.capacity + 1 } }),
    );
    expect(code).toBe('23514');
  });

  it('rejects sold + reserved beyond capacity', async () => {
    const { tier } = await seed();
    const code = await failureCode(
      prisma.ticketTier.update({ where: { id: tier.id }, data: { sold: 6, reserved: 5 } }),
    );
    expect(code).toBe('23514');
  });

  it('rejects a promo code with used_count above max_uses and percent above 100', async () => {
    const { event } = await seed();
    const base = { eventId: event.id, discountType: 'PERCENT' as const, discountValue: 10 };
    expect(
      await failureCode(
        prisma.promoCode.create({ data: { ...base, code: 'A', maxUses: 1, usedCount: 2 } }),
      ),
    ).toBe('23514');
    expect(
      await failureCode(
        prisma.promoCode.create({ data: { ...base, code: 'B', maxUses: 1, discountValue: 101 } }),
      ),
    ).toBe('23514');
  });

  it('rejects a booking with quantity 11 or refund above total', async () => {
    const s = await seed();
    expect(
      await failureCode(prisma.booking.create({ data: { ...bookingData(s), quantity: 11 } })),
    ).toBe('23514');
    expect(
      await failureCode(prisma.booking.create({ data: { ...bookingData(s), refundCents: 1001 } })),
    ).toBe('23514');
  });

  it('allows only one PENDING booking per user and event (23505)', async () => {
    const s = await seed();
    await prisma.booking.create({ data: bookingData(s) });
    expect(await failureCode(prisma.booking.create({ data: bookingData(s) }))).toBe('23505');
    // A non-pending booking for the same pair is fine.
    await prisma.booking.create({ data: { ...bookingData(s), status: 'EXPIRED' } });
  });

  it('keeps payments idempotency keys unique per user', async () => {
    const s = await seed();
    const b1 = await prisma.booking.create({ data: { ...bookingData(s), status: 'PAID' } });
    const b2 = await prisma.booking.create({ data: { ...bookingData(s), status: 'PAID' } });
    await prisma.payment.create({
      data: { bookingId: b1.id, userId: s.user.id, amountCents: 1000, idempotencyKey: 'k' },
    });
    expect(
      await failureCode(
        prisma.payment.create({
          data: { bookingId: b2.id, userId: s.user.id, amountCents: 1000, idempotencyKey: 'k' },
        }),
      ),
    ).toBe('23505');
  });
});
