import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { SweeperService } from '../src/expiry/sweeper.service.js';
import { BookingStatus, EventStatus, Role } from '../src/generated/prisma/client.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { bootTestApp, mintUsers } from './helpers/app.js';
import { resetDb } from './helpers/db.js';
import { createEvent, createPromo } from './helpers/factories.js';
import { flushThrottle } from './helpers/throttle.js';

type Minted = { id: string; accessToken: string };
type EventWithTiers = Awaited<ReturnType<typeof createEvent>>;

describe('pay (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let organizer: Minted;
  let customer: Minted;
  let event: EventWithTiers;

  const vip = () => event.tiers.find((t) => t.name === 'VIP')!;
  const tierRow = (id: string) => prisma.ticketTier.findUniqueOrThrow({ where: { id } });

  async function hold(user: Minted, quantity = 2, extra: Record<string, unknown> = {}) {
    const res = await request(app.getHttpServer())
      .post('/api/v1/bookings')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .send({ tierId: vip().id, quantity, ...extra });
    if (res.status !== 201)
      throw new Error(`hold failed: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as { id: string };
  }

  const pay = (user: Minted, bookingId: string, key?: string) => {
    const req = request(app.getHttpServer())
      .post(`/api/v1/bookings/${bookingId}/pay`)
      .set('Authorization', `Bearer ${user.accessToken}`);
    return key === undefined ? req : req.set('Idempotency-Key', key);
  };

  beforeAll(async () => {
    ({ app, prisma } = await bootTestApp());
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDb(prisma);
    await flushThrottle();
    [organizer] = await mintUsers(app, prisma, 1, Role.ORGANIZER);
    [customer] = await mintUsers(app, prisma, 1);
    event = await createEvent(prisma, organizer.id);
  });

  it('pays a hold: PAID, seats move from reserved to sold, payment records the total', async () => {
    const b = await hold(customer, 2);
    const res = await pay(customer, b.id, 'key-12345678');
    expect(res.status).toBe(200);
    expect(res.body.booking).toMatchObject({ id: b.id, status: 'PAID', totalCents: 20000 });
    expect(res.body.payment).toMatchObject({ amountCents: 20000 });
    expect(typeof res.body.payment.id).toBe('string');
    expect(typeof res.body.payment.createdAt).toBe('string');

    const tier = await tierRow(vip().id);
    expect(tier.reserved).toBe(0);
    expect(tier.sold).toBe(2);
    const row = await prisma.booking.findUniqueOrThrow({ where: { id: b.id } });
    expect(row.paidAt).not.toBeNull();
  });

  it('same key again: same payment id, still one payment row', async () => {
    const b = await hold(customer);
    const first = await pay(customer, b.id, 'key-12345678');
    const second = await pay(customer, b.id, 'key-12345678');
    expect(second.status).toBe(200);
    expect(second.body.payment.id).toBe(first.body.payment.id);
    expect(second.body.booking.status).toBe('PAID');
    expect(await prisma.payment.count()).toBe(1);
    expect((await tierRow(vip().id)).sold).toBe(2);
  });

  it('two concurrent requests with the same key: both 200, same payment, one row', async () => {
    const b = await hold(customer);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => pay(customer, b.id, 'race-key-1234')),
    );
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(results.map((r) => r.body.payment.id)).size).toBe(1);
    expect(await prisma.payment.count()).toBe(1);
    const tier = await tierRow(vip().id);
    expect(tier.sold).toBe(2);
    expect(tier.reserved).toBe(0);
  });

  it('a different key on an already paid booking: 409', async () => {
    const b = await hold(customer);
    await pay(customer, b.id, 'key-12345678').expect(200);
    const res = await pay(customer, b.id, 'another-key-1');
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Booking already paid');
    expect(await prisma.payment.count()).toBe(1);
  });

  it('the same key reused for another booking: 409', async () => {
    const b1 = await hold(customer);
    await pay(customer, b1.id, 'key-12345678').expect(200);
    const event2 = await createEvent(prisma, organizer.id);
    const res2 = await request(app.getHttpServer())
      .post('/api/v1/bookings')
      .set('Authorization', `Bearer ${customer.accessToken}`)
      .send({ tierId: event2.tiers[0]!.id, quantity: 1 })
      .expect(201);
    const res = await pay(customer, res2.body.id, 'key-12345678');
    expect(res.status).toBe(409);
    expect(res.body.message).toBe('Idempotency-Key already used for another booking');
  });

  it("another user's booking: 404, nothing changes", async () => {
    const b = await hold(customer);
    const [intruder] = await mintUsers(app, prisma, 1);
    await pay(intruder, b.id, 'key-12345678').expect(404);
    expect(await prisma.payment.count()).toBe(0);
    expect((await tierRow(vip().id)).reserved).toBe(2);
  });

  it('expired but not yet swept: 410, counters untouched', async () => {
    const b = await hold(customer);
    await prisma.booking.update({
      where: { id: b.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const res = await pay(customer, b.id, 'key-12345678');
    expect(res.status).toBe(410);
    expect(res.body.message).toBe('Reservation expired');
    const tier = await tierRow(vip().id);
    expect(tier.sold).toBe(0);
    expect(tier.reserved).toBe(2);
    expect(await prisma.payment.count()).toBe(0);
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: b.id } })).status).toBe(
      BookingStatus.PENDING,
    );
  });

  it('paying after the sweeper expired the hold: 410', async () => {
    const b = await hold(customer);
    await prisma.booking.update({
      where: { id: b.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(await app.get(SweeperService).sweep()).toBe(1);
    await pay(customer, b.id, 'key-12345678').expect(410);
    const tier = await tierRow(vip().id);
    expect(tier.sold).toBe(0);
    expect(tier.reserved).toBe(0);
  });

  it('missing or malformed Idempotency-Key: 400', async () => {
    const b = await hold(customer);
    await pay(customer, b.id).expect(400);
    await pay(customer, b.id, 'short').expect(400);
    await pay(customer, b.id, 'has spaces in it!').expect(400);
    await pay(customer, b.id, 'a'.repeat(129)).expect(400);
    expect(await prisma.payment.count()).toBe(0);
  });

  it('two users using the same key value succeed independently', async () => {
    const [second] = await mintUsers(app, prisma, 1);
    const b1 = await hold(customer, 1);
    const b2 = await hold(second, 1);
    const [r1, r2] = await Promise.all([
      pay(customer, b1.id, 'shared-key-123'),
      pay(second, b2.id, 'shared-key-123'),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r1.body.payment.id).not.toBe(r2.body.payment.id);
    expect(await prisma.payment.count()).toBe(2);
  });

  it('cancelled event: 422 and nothing is paid', async () => {
    const b = await hold(customer);
    await prisma.event.update({ where: { id: event.id }, data: { status: EventStatus.CANCELLED } });
    const res = await pay(customer, b.id, 'key-12345678');
    expect(res.status).toBe(422);
    expect(res.body.message).toBe('Event is no longer available');
    expect(await prisma.payment.count()).toBe(0);
    expect((await tierRow(vip().id)).sold).toBe(0);
  });

  it('a 100% promo booking is payable with amount 0', async () => {
    await createPromo(prisma, event.id, { code: 'FREE', discountValue: 100, maxUses: 2 });
    const b = await hold(customer, 1, { promoCode: 'free' });
    const res = await pay(customer, b.id, 'key-12345678');
    expect(res.status).toBe(200);
    expect(res.body.payment.amountCents).toBe(0);
    expect(res.body.booking.status).toBe('PAID');
  });

  it('same key twice while the booking row is locked: both 200, one payment', async () => {
    const b = await hold(customer);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const lockTaken = new Promise<void>((r) => (locked = r));
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${b.id}::uuid FOR UPDATE`;
        locked();
        await gate;
      },
      { timeout: 30_000 },
    );
    let inflight: Promise<request.Response>[];
    try {
      await lockTaken;
      inflight = [
        pay(customer, b.id, 'locked-key-123').then((r) => r),
        pay(customer, b.id, 'locked-key-123').then((r) => r),
      ];
      await new Promise((r) => setTimeout(r, 500));
    } finally {
      // Always free the row, or a failure here would leave it locked until the 30 s timeout.
      release();
      await holder;
    }
    const results = await Promise.all(inflight);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(results[0]!.body.payment.id).toBe(results[1]!.body.payment.id);
    expect(await prisma.payment.count()).toBe(1);
    const tier = await tierRow(vip().id);
    expect(tier.sold).toBe(2);
    expect(tier.reserved).toBe(0);
  });

  it('the same key used at once on two different bookings: one 200, one 409, loser stays PENDING', async () => {
    const event2 = await createEvent(prisma, organizer.id);
    const b1 = await hold(customer, 1);
    const b2 = (
      await request(app.getHttpServer())
        .post('/api/v1/bookings')
        .set('Authorization', `Bearer ${customer.accessToken}`)
        .send({ tierId: event2.tiers[0]!.id, quantity: 1 })
        .expect(201)
    ).body as { id: string };

    const results = await Promise.all([
      pay(customer, b1.id, 'shared-key-999'),
      pay(customer, b2.id, 'shared-key-999'),
    ]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    const loser = results.find((r) => r.status === 409)!;
    expect(loser.body.message).toBe('Idempotency-Key already used for another booking');
    expect(await prisma.payment.count()).toBe(1);

    const loserId = results[0]!.status === 409 ? b1.id : b2.id;
    const loserRow = await prisma.booking.findUniqueOrThrow({ where: { id: loserId } });
    expect(loserRow.status).toBe(BookingStatus.PENDING);
    const loserTier = await tierRow(loserRow.tierId);
    expect(loserTier.reserved).toBe(1);
    expect(loserTier.sold).toBe(0);
  });
});
