import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { INestApplication } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { BookingReleaseService } from '../src/bookings/booking-release.service.js';
import { EXPIRY_QUEUE, ExpiryQueue } from '../src/expiry/expiry.queue.js';
import { SweeperService } from '../src/expiry/sweeper.service.js';
import { BookingStatus, Role } from '../src/generated/prisma/client.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { bootTestApp, mintUsers } from './helpers/app.js';
import { resetDb } from './helpers/db.js';
import { createEvent, createPromo } from './helpers/factories.js';
import { flushThrottle } from './helpers/throttle.js';

type Minted = { id: string; accessToken: string };
type EventWithTiers = Awaited<ReturnType<typeof createEvent>>;

const vipOf = (event: EventWithTiers) => event.tiers.find((t) => t.name === 'VIP')!;
const regularOf = (event: EventWithTiers) => event.tiers.find((t) => t.name === 'Regular')!;

function holdFor(app: INestApplication) {
  return async (token: string, body: Record<string, unknown>) => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/bookings')
      .set('Authorization', `Bearer ${token}`)
      .send(body);
    if (res.status !== 201) {
      throw new Error(`hold failed: ${res.status} ${JSON.stringify(res.body)}`);
    }
    return res.body as { id: string; expiresAt: string };
  };
}

function restoreEnv(key: string, value: string | undefined) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

async function expireNow(prisma: PrismaService, ids: string[]) {
  await prisma.booking.updateMany({
    where: { id: { in: ids } },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });
}

describe('hold expiry (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let release: BookingReleaseService;
  let sweeper: SweeperService;
  let queue: Queue;
  let organizer: Minted;
  let customer: Minted;
  let event: EventWithTiers;
  let hold: ReturnType<typeof holdFor>;

  const tierRow = (id: string) => prisma.ticketTier.findUniqueOrThrow({ where: { id } });
  const bookingRow = (id: string) => prisma.booking.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    ({ app, prisma } = await bootTestApp());
    release = app.get(BookingReleaseService);
    sweeper = app.get(SweeperService);
    queue = app.get<Queue>(getQueueToken(EXPIRY_QUEUE));
    hold = holdFor(app);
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

  it('sweep releases an expired hold: EXPIRED, seats and promo use given back; live holds untouched', async () => {
    const promo = await createPromo(prisma, event.id, { code: 'SAVE10', maxUses: 3 });
    const expired = await hold(customer.accessToken, {
      tierId: vipOf(event).id,
      quantity: 3,
      promoCode: 'save10',
    });
    const [other] = await mintUsers(app, prisma, 1);
    const live = await hold(other.accessToken, { tierId: vipOf(event).id, quantity: 2 });
    await expireNow(prisma, [expired.id]);

    expect(await sweeper.sweep()).toBe(1);

    expect(await bookingRow(expired.id)).toMatchObject({
      status: BookingStatus.EXPIRED,
      cancelledAt: null,
    });
    expect(await bookingRow(live.id)).toMatchObject({ status: BookingStatus.PENDING });
    expect(await tierRow(vipOf(event).id)).toMatchObject({ reserved: 2, sold: 0 });
    expect(await prisma.promoCode.findUniqueOrThrow({ where: { id: promo.id } })).toMatchObject({
      usedCount: 0,
    });
    expect(await sweeper.sweep()).toBe(0);
  });

  it('releasing the same booking twice releases once (job and sweeper racing)', async () => {
    const promo = await createPromo(prisma, event.id, { code: 'SAVE10', maxUses: 3 });
    const b = await hold(customer.accessToken, {
      tierId: vipOf(event).id,
      quantity: 4,
      promoCode: 'SAVE10',
    });
    await expireNow(prisma, [b.id]);

    expect(await release.release(b.id, 'EXPIRED', { requireExpired: true })).toBe(true);
    expect(await release.release(b.id, 'EXPIRED', { requireExpired: true })).toBe(false);
    expect(await release.release(b.id, 'CANCELLED')).toBe(false);
    expect(await sweeper.sweep()).toBe(0);

    expect(await bookingRow(b.id)).toMatchObject({ status: BookingStatus.EXPIRED });
    expect(await tierRow(vipOf(event).id)).toMatchObject({ reserved: 0, sold: 0 });
    expect(await prisma.promoCode.findUniqueOrThrow({ where: { id: promo.id } })).toMatchObject({
      usedCount: 0,
    });
  });

  it('requireExpired refuses a hold that has not expired yet', async () => {
    const b = await hold(customer.accessToken, { tierId: vipOf(event).id, quantity: 2 });

    expect(await release.release(b.id, 'EXPIRED', { requireExpired: true })).toBe(false);

    expect(await bookingRow(b.id)).toMatchObject({ status: BookingStatus.PENDING });
    expect(await tierRow(vipOf(event).id)).toMatchObject({ reserved: 2 });
  });

  it('CANCELLED release of a live hold sets cancelledAt and gives the seats back', async () => {
    const b = await hold(customer.accessToken, { tierId: vipOf(event).id, quantity: 2 });

    expect(await release.release(b.id, 'CANCELLED')).toBe(true);

    const row = await bookingRow(b.id);
    expect(row.status).toBe(BookingStatus.CANCELLED);
    expect(row.cancelledAt).toBeInstanceOf(Date);
    expect(await tierRow(vipOf(event).id)).toMatchObject({ reserved: 0 });
  });

  it('a release that finds the seat counters out of sync throws and rolls back', async () => {
    const b = await hold(customer.accessToken, { tierId: vipOf(event).id, quantity: 2 });
    await prisma.ticketTier.update({ where: { id: vipOf(event).id }, data: { reserved: 1 } });

    await expect(release.release(b.id, 'CANCELLED')).rejects.toThrow();

    expect(await bookingRow(b.id)).toMatchObject({ status: BookingStatus.PENDING });
    expect(await tierRow(vipOf(event).id)).toMatchObject({ reserved: 1 });
  });

  it('two sweepers at once release 30 expired holds exactly once each, without waiting on each other', async () => {
    const customers = await mintUsers(app, prisma, 30);
    const holds = await Promise.all(
      customers.map((c) => hold(c.accessToken, { tierId: regularOf(event).id, quantity: 1 })),
    );
    expect(await tierRow(regularOf(event).id)).toMatchObject({ reserved: 30 });
    await expireNow(
      prisma,
      holds.map((h) => h.id),
    );

    const started = Date.now();
    const [a, b] = await Promise.all([sweeper.sweep(), sweeper.sweep()]);
    const elapsed = Date.now() - started;
    console.log(`[expiry] two sweepers: ${a} + ${b} released in ${elapsed} ms`);

    expect(a + b).toBe(30);
    expect(elapsed).toBeLessThan(2000);
    expect(await tierRow(regularOf(event).id)).toMatchObject({ reserved: 0, sold: 0 });
    expect(
      await prisma.booking.count({ where: { eventId: event.id, status: BookingStatus.EXPIRED } }),
    ).toBe(30);
  });

  it('a broken hold is skipped and logged while the rest of the sweep goes on, and the sweep ends', async () => {
    const promo = await createPromo(prisma, event.id, { code: 'SAVE10', maxUses: 3 });
    const broken = await hold(customer.accessToken, {
      tierId: vipOf(event).id,
      quantity: 2,
      promoCode: 'SAVE10',
    });
    const [other] = await mintUsers(app, prisma, 1);
    const healthy = await hold(other.accessToken, { tierId: regularOf(event).id, quantity: 3 });
    await expireNow(prisma, [broken.id, healthy.id]);
    await prisma.ticketTier.update({ where: { id: vipOf(event).id }, data: { reserved: 0 } });

    expect(await sweeper.sweep()).toBe(1);

    expect(await bookingRow(healthy.id)).toMatchObject({ status: BookingStatus.EXPIRED });
    expect(await tierRow(regularOf(event).id)).toMatchObject({ reserved: 0 });
    expect(await bookingRow(broken.id)).toMatchObject({ status: BookingStatus.PENDING });
    expect(await tierRow(vipOf(event).id)).toMatchObject({ reserved: 0 });
    expect(await prisma.promoCode.findUniqueOrThrow({ where: { id: promo.id } })).toMatchObject({
      usedCount: 1,
    });
  });

  it('sweeping while customers book with the same promo and tier never deadlocks into a 5xx', async () => {
    const big = await createEvent(prisma, organizer.id, {
      venueCapacity: 200,
      tiers: [{ name: 'GA', priceCents: 1000, capacity: 200 }],
    });
    const tierId = big.tiers[0].id;
    const promo = await createPromo(prisma, big.id, { code: 'RACE', maxUses: 200 });

    const oldCustomers = await mintUsers(app, prisma, 20);
    const old = await Promise.all(
      oldCustomers.map((c) => hold(c.accessToken, { tierId, quantity: 1, promoCode: 'RACE' })),
    );
    await expireNow(
      prisma,
      old.map((h) => h.id),
    );

    const newCustomers = await mintUsers(app, prisma, 20);
    const [swept, ...responses] = await Promise.all([
      sweeper.sweep(),
      ...newCustomers.map((c) =>
        request(app.getHttpServer())
          .post('/api/v1/bookings')
          .set('Authorization', `Bearer ${c.accessToken}`)
          .send({ tierId, quantity: 1, promoCode: 'RACE' }),
      ),
    ]);
    const statuses = (responses as request.Response[]).map((r) => r.status);
    console.log(
      `[expiry] sweep vs bookings: swept=${String(swept)} statuses=${statuses.join(',')}`,
    );

    expect(statuses.filter((st) => st >= 500)).toEqual([]);
    expect(statuses.filter((st) => st === 201)).toHaveLength(20);
    expect(swept).toBe(20);
    expect(await tierRow(tierId)).toMatchObject({ reserved: 20, sold: 0 });
    expect(await prisma.promoCode.findUniqueOrThrow({ where: { id: promo.id } })).toMatchObject({
      usedCount: 20,
    });
  });

  it('an expired but unswept hold does not block booking the same event again', async () => {
    const promo = await createPromo(prisma, event.id, { code: 'SAVE10', maxUses: 1 });
    const old = await hold(customer.accessToken, {
      tierId: vipOf(event).id,
      quantity: 3,
      promoCode: 'SAVE10',
    });
    await expireNow(prisma, [old.id]);

    const fresh = await hold(customer.accessToken, {
      tierId: vipOf(event).id,
      quantity: 2,
      promoCode: 'SAVE10',
    });

    expect(fresh.id).not.toBe(old.id);
    expect(await bookingRow(old.id)).toMatchObject({ status: BookingStatus.EXPIRED });
    expect(await bookingRow(fresh.id)).toMatchObject({ status: BookingStatus.PENDING });
    expect(await tierRow(vipOf(event).id)).toMatchObject({ reserved: 2 });
    expect(await prisma.promoCode.findUniqueOrThrow({ where: { id: promo.id } })).toMatchObject({
      usedCount: 1,
    });
  });

  it('schedules a delayed job per hold (jobId = bookingId) and cancel removes it', async () => {
    const b = await hold(customer.accessToken, { tierId: vipOf(event).id, quantity: 1 });

    const job = await queue.getJob(b.id);
    expect(job).toBeDefined();
    expect(job!.name).toBe('expire');
    expect(job!.data).toEqual({ bookingId: b.id });
    expect(await job!.isDelayed()).toBe(true);
    const fireAt = job!.timestamp + (job!.delay ?? 0);
    expect(Math.abs(fireAt - new Date(b.expiresAt).getTime())).toBeLessThan(2000);

    const expiry = app.get(ExpiryQueue);
    await expiry.cancel(b.id);
    expect(await queue.getJob(b.id)).toBeUndefined();
    await expect(expiry.cancel(b.id)).resolves.toBeUndefined();
  });
});

describe('hold expiry via the BullMQ worker (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const saved = {
    worker: process.env.EXPIRY_WORKER_ENABLED,
    ttl: process.env.HOLD_TTL_SECONDS_OVERRIDE,
  };

  beforeAll(async () => {
    process.env.EXPIRY_WORKER_ENABLED = 'true';
    process.env.HOLD_TTL_SECONDS_OVERRIDE = '1';
    ({ app, prisma } = await bootTestApp());
    // Drop jobs left in the test Redis DB by earlier suites so only this test's job runs.
    await app.get<Queue>(getQueueToken(EXPIRY_QUEUE)).obliterate({ force: true });
  });
  afterAll(async () => {
    await app.close();
    restoreEnv('EXPIRY_WORKER_ENABLED', saved.worker);
    restoreEnv('HOLD_TTL_SECONDS_OVERRIDE', saved.ttl);
  });

  it('expires a 1-second hold on time without the sweeper', async () => {
    await resetDb(prisma);
    await flushThrottle();
    const [organizer] = await mintUsers(app, prisma, 1, Role.ORGANIZER);
    const [customer] = await mintUsers(app, prisma, 1);
    const event = await createEvent(prisma, organizer.id);
    const tierId = vipOf(event).id;

    const created = Date.now();
    const b = await holdFor(app)(customer.accessToken, { tierId, quantity: 2 });
    expect(new Date(b.expiresAt).getTime() - created).toBeLessThan(2000);
    expect(await prisma.ticketTier.findUniqueOrThrow({ where: { id: tierId } })).toMatchObject({
      reserved: 2,
    });

    let status: BookingStatus = BookingStatus.PENDING;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      status = (await prisma.booking.findUniqueOrThrow({ where: { id: b.id } })).status;
      if (status !== BookingStatus.PENDING) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    console.log(`[expiry] worker released the hold ${Date.now() - created} ms after booking`);

    expect(status).toBe(BookingStatus.EXPIRED);
    expect(await prisma.ticketTier.findUniqueOrThrow({ where: { id: tierId } })).toMatchObject({
      reserved: 0,
    });
  });
});
