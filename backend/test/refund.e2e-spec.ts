import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { BookingStatus, Role } from '../src/generated/prisma/client.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { bootTestApp, mintUsers } from './helpers/app.js';
import { resetDb } from './helpers/db.js';
import { createEvent, createPromo } from './helpers/factories.js';
import { flushThrottle } from './helpers/throttle.js';

type Minted = { id: string; accessToken: string };
type EventWithTiers = Awaited<ReturnType<typeof createEvent>>;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe('cancel, refund quote and refund (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let organizer: Minted;
  let customer: Minted;
  let event: EventWithTiers;

  const vip = () => event.tiers.find((t) => t.name === 'VIP')!;
  const tierRow = (id: string) => prisma.ticketTier.findUniqueOrThrow({ where: { id } });
  const auth = (u: Minted) => ({ Authorization: `Bearer ${u.accessToken}` });
  const api = (method: 'get' | 'post', path: string, u: Minted) =>
    request(app.getHttpServer())[method](`/api/v1${path}`).set(auth(u));

  async function hold(
    user: Minted,
    quantity = 2,
    extra: Record<string, unknown> = {},
    tierId?: string,
  ) {
    const res = await api('post', '/bookings', user).send({
      tierId: tierId ?? vip().id,
      quantity,
      ...extra,
    });
    if (res.status !== 201)
      throw new Error(`hold failed: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as { id: string };
  }

  /** Holds, pays, then moves the event start so it is `inMs` from now. */
  async function paid(
    user: Minted,
    inMs: number,
    quantity = 2,
    extra: Record<string, unknown> = {},
  ) {
    const b = await hold(user, quantity, extra);
    await api('post', `/bookings/${b.id}/pay`, user)
      .set('Idempotency-Key', `key-${b.id}`)
      .expect(200);
    await prisma.event.update({
      where: { id: event.id },
      data: { startsAt: new Date(Date.now() + inMs) },
    });
    return b;
  }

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

  describe('refund', () => {
    it('10 days out: quote 100%, refund returns everything and frees the seats', async () => {
      const promo = await createPromo(prisma, event.id, { code: 'SAVE10', maxUses: 5 });
      const b = await paid(customer, 10 * DAY, 2, { promoCode: 'SAVE10' });
      const total = (await prisma.booking.findUniqueOrThrow({ where: { id: b.id } })).totalCents;

      const quote = await api('get', `/bookings/${b.id}/refund-quote`, customer).expect(200);
      expect(quote.body).toEqual({ refundable: true, percent: 100, refundCents: total });

      const res = await api('post', `/bookings/${b.id}/refund`, customer).expect(200);
      expect(res.body).toMatchObject({
        id: b.id,
        status: 'REFUNDED',
        refundCents: total,
        refundReason: 'CUSTOMER',
      });
      expect(typeof res.body.refundedAt).toBe('string');
      const tier = await tierRow(vip().id);
      expect(tier.sold).toBe(0);
      expect(tier.reserved).toBe(0);
      expect(
        (await prisma.promoCode.findUniqueOrThrow({ where: { id: promo.id } })).usedCount,
      ).toBe(1);
    });

    it('3 days out: 50%, floored on an odd total', async () => {
      const odd = await createEvent(prisma, organizer.id, {
        tiers: [{ name: 'Odd', priceCents: 999, capacity: 10 }],
      });
      const b = await hold(customer, 1, {}, odd.tiers[0]!.id);
      await api('post', `/bookings/${b.id}/pay`, customer)
        .set('Idempotency-Key', 'odd-key-1234')
        .expect(200);
      await prisma.event.update({
        where: { id: odd.id },
        data: { startsAt: new Date(Date.now() + 3 * DAY) },
      });

      const quote = await api('get', `/bookings/${b.id}/refund-quote`, customer).expect(200);
      expect(quote.body).toEqual({ refundable: true, percent: 50, refundCents: 499 });
      const res = await api('post', `/bookings/${b.id}/refund`, customer).expect(200);
      expect(res.body).toMatchObject({ status: 'REFUNDED', refundCents: 499 });
      expect((await tierRow(odd.tiers[0]!.id)).sold).toBe(0);
    });

    it('24 hours out: quote not refundable, refund 422, nothing changes', async () => {
      const b = await paid(customer, DAY);
      const quote = await api('get', `/bookings/${b.id}/refund-quote`, customer).expect(200);
      expect(quote.body).toEqual({
        refundable: false,
        percent: 0,
        refundCents: 0,
        reason: 'Not refundable within 48 hours of the event',
      });
      const res = await api('post', `/bookings/${b.id}/refund`, customer);
      expect(res.status).toBe(422);
      expect(res.body.message).toBe('Not refundable within 48 hours of the event');
      expect((await prisma.booking.findUniqueOrThrow({ where: { id: b.id } })).status).toBe(
        BookingStatus.PAID,
      );
      expect((await tierRow(vip().id)).sold).toBe(2);
    });

    it('refunding a PENDING booking: 409, quote says only paid bookings', async () => {
      const b = await hold(customer);
      const quote = await api('get', `/bookings/${b.id}/refund-quote`, customer).expect(200);
      expect(quote.body).toEqual({
        refundable: false,
        percent: 0,
        refundCents: 0,
        reason: 'Only paid bookings can be refunded',
      });
      const res = await api('post', `/bookings/${b.id}/refund`, customer);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Booking is not refundable');
      expect((await tierRow(vip().id)).reserved).toBe(2);
    });

    it('refunding twice: second is 409 and sold is decremented once', async () => {
      const b = await paid(customer, 10 * DAY);
      await api('post', `/bookings/${b.id}/refund`, customer).expect(200);
      await api('post', `/bookings/${b.id}/refund`, customer).expect(409);
      expect((await tierRow(vip().id)).sold).toBe(0);
    });

    it('two concurrent refunds: one 200, one 409, sold decremented once', async () => {
      // A second paid booking keeps sold > 0, so a double decrement cannot hide behind a floor.
      const [other] = await mintUsers(app, prisma, 1);
      const keep = await hold(other, 3);
      await api('post', `/bookings/${keep.id}/pay`, other)
        .set('Idempotency-Key', 'keep-key-1234')
        .expect(200);
      const b = await paid(customer, 10 * DAY, 2);
      expect((await tierRow(vip().id)).sold).toBe(5);

      const results = await Promise.all(
        Array.from({ length: 2 }, () => api('post', `/bookings/${b.id}/refund`, customer)),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect((await tierRow(vip().id)).sold).toBe(3);
    });

    it("someone else's booking: 404 on quote and refund", async () => {
      const b = await paid(customer, 10 * DAY);
      const [intruder] = await mintUsers(app, prisma, 1);
      await api('get', `/bookings/${b.id}/refund-quote`, intruder).expect(404);
      await api('post', `/bookings/${b.id}/refund`, intruder).expect(404);
      expect((await tierRow(vip().id)).sold).toBe(2);
    });
  });

  describe('cancel', () => {
    it('cancels a PENDING hold: seats and promo use come back', async () => {
      const promo = await createPromo(prisma, event.id, { code: 'SAVE10', maxUses: 5 });
      const b = await hold(customer, 2, { promoCode: 'SAVE10' });
      expect((await tierRow(vip().id)).reserved).toBe(2);
      expect(
        (await prisma.promoCode.findUniqueOrThrow({ where: { id: promo.id } })).usedCount,
      ).toBe(1);

      const res = await api('post', `/bookings/${b.id}/cancel`, customer).expect(200);
      expect(res.body).toMatchObject({ id: b.id, status: 'CANCELLED' });
      expect((await tierRow(vip().id)).reserved).toBe(0);
      expect(
        (await prisma.promoCode.findUniqueOrThrow({ where: { id: promo.id } })).usedCount,
      ).toBe(0);
    });

    it('cancelling a PAID booking: 409 and nothing changes', async () => {
      const b = await paid(customer, 10 * DAY);
      const res = await api('post', `/bookings/${b.id}/cancel`, customer);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Only pending bookings can be cancelled');
      expect((await tierRow(vip().id)).sold).toBe(2);
    });

    it("someone else's booking: 404", async () => {
      const b = await hold(customer);
      const [intruder] = await mintUsers(app, prisma, 1);
      await api('post', `/bookings/${b.id}/cancel`, intruder).expect(404);
      expect((await tierRow(vip().id)).reserved).toBe(2);
    });
  });

  describe('listing', () => {
    it('/bookings/me: only own bookings, newest first, with event and tier, paginated', async () => {
      const [other] = await mintUsers(app, prisma, 1);
      await hold(other, 1);
      const events = [event, await createEvent(prisma, organizer.id, { title: 'Second' })];
      const ids: string[] = [];
      for (const e of events) {
        ids.push((await hold(customer, 1, {}, e.tiers[0]!.id)).id);
        await new Promise((r) => setTimeout(r, 5));
      }
      const e3 = await createEvent(prisma, organizer.id, { title: 'Third' });
      ids.push((await hold(customer, 1, {}, e3.tiers[0]!.id)).id);

      const res = await api('get', '/bookings/me', customer).expect(200);
      expect(res.body).toMatchObject({ page: 1, limit: 20, total: 3 });
      expect(res.body.items.map((i: { id: string }) => i.id)).toEqual([...ids].reverse());
      expect(res.body.items[2]).toMatchObject({
        event: { id: event.id, title: 'Test Event', venue: 'Test Arena' },
        tier: { id: event.tiers[0]!.id, name: event.tiers[0]!.name },
      });
      expect(typeof res.body.items[2].event.startsAt).toBe('string');

      const p2 = await api('get', '/bookings/me?page=2&limit=2', customer).expect(200);
      expect(p2.body).toMatchObject({ page: 2, limit: 2, total: 3 });
      expect(p2.body.items.map((i: { id: string }) => i.id)).toEqual([ids[0]]);
    });

    it('/bookings/me: status filter and bad paging', async () => {
      const b = await hold(customer, 1);
      await api('post', `/bookings/${b.id}/cancel`, customer).expect(200);
      const pending = await api('get', '/bookings/me?status=PENDING', customer).expect(200);
      expect(pending.body.total).toBe(0);
      const cancelled = await api('get', '/bookings/me?status=CANCELLED', customer).expect(200);
      expect(cancelled.body.total).toBe(1);
      await api('get', '/bookings/me?status=NOPE', customer).expect(400);
      await api('get', '/bookings/me?limit=101', customer).expect(400);
      await api('get', '/bookings/me?page=0', customer).expect(400);
    });

    it('GET /bookings/:id: owner 200, other user 404, admin 200', async () => {
      const b = await hold(customer);
      const [intruder] = await mintUsers(app, prisma, 1);
      const [admin] = await mintUsers(app, prisma, 1, Role.ADMIN);
      const own = await api('get', `/bookings/${b.id}`, customer).expect(200);
      expect(own.body).toMatchObject({ id: b.id, event: { id: event.id }, tier: { name: 'VIP' } });
      await api('get', `/bookings/${b.id}`, intruder).expect(404);
      const asAdmin = await api('get', `/bookings/${b.id}`, admin).expect(200);
      expect(asAdmin.body.id).toBe(b.id);
    });
  });
});
