import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { BookingStatus, Role } from '../src/generated/prisma/client.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { bootTestApp, mintUsers } from './helpers/app.js';
import { resetDb } from './helpers/db.js';
import { createEvent } from './helpers/factories.js';
import { flushThrottle } from './helpers/throttle.js';

type Minted = { id: string; accessToken: string };
type EventWithTiers = Awaited<ReturnType<typeof createEvent>>;

describe('organizer reports (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let organizer: Minted;
  let other: Minted;
  let admin: Minted;
  let customers: Minted[];
  let event: EventWithTiers;

  const auth = (u: Minted) => ({ Authorization: `Bearer ${u.accessToken}` });
  const get = (path: string, u: Minted) =>
    request(app.getHttpServer()).get(`/api/v1${path}`).set(auth(u));
  const tier = (e: EventWithTiers, name: string) => e.tiers.find((t) => t.name === name)!;

  async function seedBooking(
    e: EventWithTiers,
    tierName: string,
    userId: string,
    o: {
      quantity: number;
      total: number;
      status: BookingStatus;
      refund?: number;
      discount?: number;
      expiresAt?: Date;
    },
  ) {
    const t = tier(e, tierName);
    return prisma.booking.create({
      data: {
        userId,
        eventId: e.id,
        tierId: t.id,
        quantity: o.quantity,
        unitPriceCents: t.priceCents,
        discountCents: o.discount ?? 0,
        totalCents: o.total,
        status: o.status,
        expiresAt: o.expiresAt ?? new Date(Date.now() + 600_000),
        refundCents: o.refund ?? 0,
      },
    });
  }

  beforeAll(async () => {
    ({ app, prisma } = await bootTestApp());
  });
  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await flushThrottle();
    await resetDb(prisma);
    [organizer] = await mintUsers(app, prisma, 1, Role.ORGANIZER);
    [other] = await mintUsers(app, prisma, 1, Role.ORGANIZER);
    [admin] = await mintUsers(app, prisma, 1, Role.ADMIN);
    customers = await mintUsers(app, prisma, 4, Role.CUSTOMER);
    event = await createEvent(prisma, organizer.id, {
      title: 'Report Event',
      tiers: [
        { name: 'VIP', priceCents: 5000, capacity: 10, sold: 2 },
        { name: 'Regular', priceCents: 2000, capacity: 20, sold: 3 },
        { name: 'Empty', priceCents: 1000, capacity: 5 },
      ],
    });
    await seedBooking(event, 'VIP', customers[0].id, {
      quantity: 2,
      total: 10000,
      status: BookingStatus.PAID,
    });
    await seedBooking(event, 'Regular', customers[1].id, {
      quantity: 3,
      total: 4800,
      discount: 1200,
      status: BookingStatus.PAID,
    });
    await seedBooking(event, 'Regular', customers[2].id, {
      quantity: 1,
      total: 2000,
      status: BookingStatus.REFUNDED,
      refund: 1000,
    });
  });

  it('reports tickets sold and earnings after the platform fee', async () => {
    const res = await get(`/organizer/events/${event.id}/report`, organizer).expect(200);
    expect(res.body).toMatchObject({
      eventId: event.id,
      title: 'Report Event',
      status: 'PUBLISHED',
      currency: 'BDT',
      feeBps: 1000,
    });
    const byName = Object.fromEntries(
      (res.body.tiers as { name: string }[]).map((t) => [t.name, t]),
    );
    expect(byName.VIP).toMatchObject({
      priceCents: 5000,
      capacity: 10,
      ticketsSold: 2,
      activeHolds: 0,
      available: 8,
      grossCents: 10000,
      refundedCents: 0,
      platformFeeCents: 1000,
      netCents: 9000,
    });
    expect(byName.Regular).toMatchObject({
      ticketsSold: 3,
      grossCents: 6800,
      refundedCents: 1000,
      platformFeeCents: 580,
      netCents: 5220,
    });
    expect(res.body.totals).toMatchObject({
      ticketsSold: 5,
      grossCents: 16800,
      refundedCents: 1000,
      platformFeeCents: 1580,
      netCents: 14220,
    });
  });

  it('lists a tier with no bookings with zeros', async () => {
    const res = await get(`/organizer/events/${event.id}/report`, organizer).expect(200);
    const empty = (res.body.tiers as { name: string }[]).find((t) => t.name === 'Empty');
    expect(empty).toMatchObject({
      ticketsSold: 0,
      activeHolds: 0,
      available: 5,
      grossCents: 0,
      refundedCents: 0,
      platformFeeCents: 0,
      netCents: 0,
    });
  });

  it('counts only live PENDING bookings as active holds', async () => {
    await prisma.ticketTier.update({ where: { id: tier(event, 'VIP').id }, data: { reserved: 2 } });
    await seedBooking(event, 'VIP', customers[3].id, {
      quantity: 2,
      total: 10000,
      status: BookingStatus.PENDING,
    });
    const res = await get(`/organizer/events/${event.id}/report`, organizer).expect(200);
    const vip = (res.body.tiers as { name: string }[]).find((t) => t.name === 'VIP');
    expect(vip).toMatchObject({ activeHolds: 2, available: 6, ticketsSold: 2, grossCents: 10000 });
  });

  it('enforces ownership and roles', async () => {
    await get(`/organizer/events/${event.id}/report`, other).expect(403);
    await get(`/organizer/events/${event.id}/report`, customers[0]).expect(403);
    await get(`/organizer/events/${event.id}/report`, admin).expect(200);
    await get(`/organizer/events/00000000-0000-7000-8000-000000000000/report`, organizer).expect(
      404,
    );
    await get(`/organizer/events/${event.id}/report`, { id: '', accessToken: 'bad' }).expect(401);
  });

  it('summarises only the caller events, matching the per-event report', async () => {
    const foreign = await createEvent(prisma, other.id, { title: 'Not Mine' });
    await seedBooking(foreign, 'VIP', customers[0].id, {
      quantity: 1,
      total: 10000,
      status: BookingStatus.PAID,
    });

    const res = await get('/organizer/report', organizer).expect(200);
    expect(res.body).toHaveLength(1);
    const detail = await get(`/organizer/events/${event.id}/report`, organizer).expect(200);
    expect(res.body[0]).toEqual({
      eventId: event.id,
      title: 'Report Event',
      status: 'PUBLISHED',
      startsAt: detail.body.startsAt,
      totals: detail.body.totals,
    });

    await get('/organizer/report', customers[0]).expect(403);
    const all = await get('/organizer/report', admin).expect(200);
    expect(all.body).toHaveLength(2);
    const filtered = await get(`/organizer/report?organizerId=${other.id}`, admin).expect(200);
    expect(filtered.body.map((e: { eventId: string }) => e.eventId)).toEqual([foreign.id]);
  });

  it('ignores organizerId for a non-admin organizer (still only their own events)', async () => {
    await createEvent(prisma, other.id, { title: 'Not Mine' });
    const res = await get(`/organizer/report?organizerId=${other.id}`, organizer).expect(200);
    expect(res.body.map((e: { eventId: string }) => e.eventId)).toEqual([event.id]);
  });

  it('excludes an expired PENDING booking from activeHolds', async () => {
    await seedBooking(event, 'VIP', customers[3].id, {
      quantity: 2,
      total: 10000,
      status: BookingStatus.PENDING,
      expiresAt: new Date(Date.now() - 60_000),
    });
    const res = await get(`/organizer/events/${event.id}/report`, organizer).expect(200);
    const vip = (res.body.tiers as { name: string }[]).find((t) => t.name === 'VIP');
    expect(vip).toMatchObject({ activeHolds: 0, ticketsSold: 2, grossCents: 10000 });
    expect(res.body.totals.activeHolds).toBe(0);
  });

  it('excludes CANCELLED and EXPIRED bookings from gross and ticketsSold', async () => {
    await seedBooking(event, 'VIP', customers[3].id, {
      quantity: 4,
      total: 20000,
      status: BookingStatus.CANCELLED,
    });
    await seedBooking(event, 'VIP', customers[3].id, {
      quantity: 3,
      total: 15000,
      status: BookingStatus.EXPIRED,
    });
    const res = await get(`/organizer/events/${event.id}/report`, organizer).expect(200);
    const vip = (res.body.tiers as { name: string }[]).find((t) => t.name === 'VIP');
    expect(vip).toMatchObject({ ticketsSold: 2, grossCents: 10000, netCents: 9000 });
    expect(res.body.totals).toMatchObject({ ticketsSold: 5, grossCents: 16800, netCents: 14220 });
  });
});
