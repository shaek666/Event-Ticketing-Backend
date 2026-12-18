import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { BookingStatus, EventStatus, Role } from '../src/generated/prisma/client.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { bootTestApp, mintUsers } from './helpers/app.js';
import { resetDb } from './helpers/db.js';
import { createEvent, createPromo } from './helpers/factories.js';
import { flushThrottle } from './helpers/throttle.js';

type Minted = { id: string; accessToken: string };
type EventWithTiers = Awaited<ReturnType<typeof createEvent>>;

const DAY = 86_400_000;

describe('organizer cancels an event (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let baseUrl: string;
  let organizer: Minted;
  let customers: Minted[];
  let event: EventWithTiers;

  const vip = () => event.tiers.find((t) => t.name === 'VIP')!;
  const regular = () => event.tiers.find((t) => t.name === 'Regular')!;
  const auth = (u: Minted) => ({ Authorization: `Bearer ${u.accessToken}` });
  const api = (method: 'get' | 'post', path: string, u: Minted) =>
    request(app.getHttpServer())[method](`/api/v1${path}`).set(auth(u));
  const cancelEvent = (u: Minted, id = event.id) => api('post', `/events/${id}/cancel`, u);

  async function hold(user: Minted, tierId: string, quantity = 2, promoCode?: string) {
    const res = await api('post', '/bookings', user).send({
      tierId,
      quantity,
      ...(promoCode && { promoCode }),
    });
    if (res.status !== 201)
      throw new Error(`hold failed: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as { id: string; totalCents: number };
  }

  async function paid(user: Minted, tierId: string, quantity = 2, promoCode?: string) {
    const b = await hold(user, tierId, quantity, promoCode);
    await api('post', `/bookings/${b.id}/pay`, user)
      .set('Idempotency-Key', `key-${b.id}`)
      .expect(200);
    return b;
  }

  const bookingRow = (id: string) => prisma.booking.findUniqueOrThrow({ where: { id } });
  const tierRow = (id: string) => prisma.ticketTier.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    ({ app, prisma } = await bootTestApp());
    await app.listen(0, '127.0.0.1');
    const server = app.getHttpServer() as Server;
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDb(prisma);
    await flushThrottle();
    [organizer] = await mintUsers(app, prisma, 1, Role.ORGANIZER);
    customers = await mintUsers(app, prisma, 5);
    // One day out: a customer refund would be 0% here, an event cancel is still 100%.
    event = await createEvent(prisma, organizer.id, { startsAt: new Date(Date.now() + DAY) });
  });

  it('refunds every PAID booking 100% and cancels PENDING holds, inside 48 h', async () => {
    const [c1, c2, c3] = customers as [Minted, Minted, Minted];
    const p1 = await paid(c1, vip().id, 2);
    const p2 = await paid(c2, regular().id, 3);
    const h3 = await hold(c3, vip().id, 1);

    const res = await cancelEvent(organizer).expect(200);
    expect(res.body).toEqual({ refunded: 2, cancelledHolds: 1 });

    for (const p of [p1, p2]) {
      const row = await bookingRow(p.id);
      expect(row.status).toBe(BookingStatus.REFUNDED);
      expect(row.refundCents).toBe(row.totalCents);
      expect(row.refundCents).toBeGreaterThan(0);
      expect(row.refundReason).toBe('EVENT_CANCELLED');
      expect(row.refundedAt).toBeInstanceOf(Date);
    }
    const pending = await bookingRow(h3.id);
    expect(pending.status).toBe(BookingStatus.CANCELLED);
    expect(pending.cancelledAt).toBeInstanceOf(Date);

    for (const t of [vip(), regular()]) {
      expect(await tierRow(t.id)).toMatchObject({ sold: 0, reserved: 0 });
    }
    const ev = await prisma.event.findUniqueOrThrow({ where: { id: event.id } });
    expect(ev.status).toBe(EventStatus.CANCELLED);

    // The customer sees the refund in My Bookings.
    const mine = await api('get', '/bookings/me', c1).expect(200);
    expect(mine.body.items[0]).toMatchObject({
      id: p1.id,
      status: 'REFUNDED',
      refundCents: p1.totalCents,
      refundReason: 'EVENT_CANCELLED',
    });
  });

  it('blocks new bookings and payments after the cancel (422)', async () => {
    const [c1, c2] = customers as [Minted, Minted];
    const h = await hold(c1, vip().id, 1);
    await cancelEvent(organizer).expect(200);

    const book = await api('post', '/bookings', c2).send({ tierId: vip().id, quantity: 1 });
    expect(book.status).toBe(422);
    const pay = await api('post', `/bookings/${h.id}/pay`, c1).set(
      'Idempotency-Key',
      'after-cancel',
    );
    expect(pay.status).toBe(422);
    expect((await bookingRow(h.id)).status).toBe(BookingStatus.CANCELLED);
  });

  it('restores the promo use of a cancelled hold but not of a refunded booking', async () => {
    const [c1, c2] = customers as [Minted, Minted];
    const promo = await createPromo(prisma, event.id, { code: 'SAVE10', maxUses: 5 });
    await paid(c1, vip().id, 1, 'SAVE10');
    await hold(c2, vip().id, 1, 'SAVE10');
    expect((await prisma.promoCode.findUniqueOrThrow({ where: { id: promo.id } })).usedCount).toBe(
      2,
    );

    await cancelEvent(organizer).expect(200);
    const after = await prisma.promoCode.findUniqueOrThrow({ where: { id: promo.id } });
    expect(after.usedCount).toBe(1);
  });

  it('authorization: other organizer 403, customer 403, admin 200, missing 404', async () => {
    const [other] = await mintUsers(app, prisma, 1, Role.ORGANIZER);
    const [admin] = await mintUsers(app, prisma, 1, Role.ADMIN);
    const [customer] = customers as [Minted];

    await cancelEvent(other!).expect(403);
    await cancelEvent(customer).expect(403);
    await cancelEvent(organizer, '00000000-0000-7000-8000-000000000000').expect(404);
    const ok = await cancelEvent(admin!).expect(200);
    expect(ok.body).toEqual({ refunded: 0, cancelledHolds: 0 });
  });

  it('cancelling twice is a 409', async () => {
    await cancelEvent(organizer).expect(200);
    const res = await cancelEvent(organizer).expect(409);
    expect(res.body.message).toBe('Event is already cancelled');
  });

  it('a DRAFT event can be cancelled', async () => {
    const draft = await createEvent(prisma, organizer.id, { status: EventStatus.DRAFT });
    const res = await cancelEvent(organizer, draft.id).expect(200);
    expect(res.body).toEqual({ refunded: 0, cancelledHolds: 0 });
    const ev = await prisma.event.findUniqueOrThrow({ where: { id: draft.id } });
    expect(ev.status).toBe(EventStatus.CANCELLED);
  });

  it('an in-flight payment finishes first, then the cancel refunds it', async () => {
    const [c1] = customers as [Minted];
    const h = await hold(c1, vip().id, 2);
    // Park the payment after it took the event FOR SHARE and marked the booking PAID: it waits
    // for the tier row, which this transaction holds.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const lockTaken = new Promise<void>((r) => (locked = r));
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM ticket_tiers WHERE id = ${vip().id}::uuid FOR UPDATE`;
        locked();
        await gate;
      },
      { timeout: 30_000 },
    );
    let pay!: Promise<request.Response>;
    let cancel!: Promise<request.Response>;
    try {
      await lockTaken;
      pay = api('post', `/bookings/${h.id}/pay`, c1).set('Idempotency-Key', 'inflight-key').then();
      await new Promise((r) => setTimeout(r, 300));
      cancel = cancelEvent(organizer).then();
      await new Promise((r) => setTimeout(r, 300));
    } finally {
      release();
      await holder;
    }
    expect((await pay).status).toBe(200);
    const c = await cancel;
    expect(c.status).toBe(200);
    expect(c.body).toEqual({ refunded: 1, cancelledHolds: 0 });
    const row = await bookingRow(h.id);
    expect(row.status).toBe(BookingStatus.REFUNDED);
    expect(row.refundCents).toBe(row.totalCents);
    expect(await tierRow(vip().id)).toMatchObject({ sold: 0, reserved: 0 });
  });

  it.each([0, 5, 15, 30])(
    'Review Focus #6: cancel (started +%i ms) racing 5 payments never leaves a PAID booking',
    async (cancelDelayMs) => {
      const holds = await Promise.all(customers.map((c) => hold(c, vip().id, 2)));

      const post = (path: string, u: Minted, headers: Record<string, string> = {}) =>
        fetch(`${baseUrl}/api/v1${path}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${u.accessToken}`, ...headers },
        }).then(async (r) => ({ status: r.status, body: (await r.json()) as unknown }));

      const [cancel, ...pays] = await Promise.all([
        new Promise((r) => setTimeout(r, cancelDelayMs)).then(() =>
          post(`/events/${event.id}/cancel`, organizer),
        ),
        ...customers.map((c, i) =>
          post(`/bookings/${holds[i]!.id}/pay`, c, { 'Idempotency-Key': `race-${i}-key` }),
        ),
      ]);

      expect(cancel!.status).toBe(200);
      const paidOk = pays.filter((p) => p.status === 200).length;
      expect(cancel!.body).toEqual({ refunded: paidOk, cancelledHolds: 5 - paidOk });

      for (const [i, p] of pays.entries()) {
        const row = await bookingRow(holds[i]!.id);
        if (p.status === 200) {
          expect(row.status).toBe(BookingStatus.REFUNDED);
          expect(row.refundCents).toBe(row.totalCents);
          expect(row.refundReason).toBe('EVENT_CANCELLED');
        } else {
          expect([409, 410, 422]).toContain(p.status);
          expect(row.status).toBe(BookingStatus.CANCELLED);
        }
      }
      expect(
        await prisma.booking.count({ where: { eventId: event.id, status: BookingStatus.PAID } }),
      ).toBe(0);
      expect(await tierRow(vip().id)).toMatchObject({ sold: 0, reserved: 0 });
    },
  );

  /** Waits until `n` backends of this database are blocked on a lock. */
  async function waitForLockWaiters(n: number) {
    for (let i = 0; i < 100; i++) {
      const [row] = await prisma.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (row!.waiting >= n) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`timed out waiting for ${n} lock waiter(s)`);
  }

  it('no deadlock with a customer cancel of a hold the event cancel has not reached yet', async () => {
    const [c1, c2] = customers as [Minted, Minted];
    const promo = await createPromo(prisma, event.id, { code: 'SAVE10', maxUses: 5 });
    const b1 = await hold(c1, vip().id, 1, 'SAVE10');
    const b2 = await hold(c2, vip().id, 1, 'SAVE10');

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const lockTaken = new Promise<void>((r) => (locked = r));
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM ticket_tiers WHERE id = ${vip().id}::uuid FOR UPDATE`;
        locked();
        await gate;
      },
      { timeout: 30_000 },
    );
    let eventCancel!: Promise<request.Response>;
    let customerCancel!: Promise<request.Response>;
    try {
      await lockTaken;
      // The event cancel goes first and parks on the tier while holding B1 and the promo row.
      eventCancel = cancelEvent(organizer).then();
      await waitForLockWaiters(1);
      // The customer cancel locks B2, then waits for the promo row the event cancel holds.
      customerCancel = api('post', `/bookings/${b2.id}/cancel`, c2).then();
      await waitForLockWaiters(2);
    } finally {
      release();
      await holder;
    }

    const [ev, cc] = await Promise.all([eventCancel, customerCancel]);
    expect(ev.status).toBe(200);
    expect([200, 409]).toContain(cc.status);
    expect(ev.body.cancelledHolds + (cc.status === 200 ? 1 : 0)).toBe(2);
    for (const id of [b1.id, b2.id]) {
      expect((await bookingRow(id)).status).toBe(BookingStatus.CANCELLED);
    }
    expect(await tierRow(vip().id)).toMatchObject({ sold: 0, reserved: 0 });
    expect((await prisma.promoCode.findUniqueOrThrow({ where: { id: promo.id } })).usedCount).toBe(
      0,
    );
  });
});
