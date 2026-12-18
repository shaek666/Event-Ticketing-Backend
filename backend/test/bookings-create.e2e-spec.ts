import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { BookingStatus, EventStatus, Role } from '../src/generated/prisma/client.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { bootTestApp, mintUsers } from './helpers/app.js';
import { resetDb } from './helpers/db.js';
import { createEvent, createPromo } from './helpers/factories.js';
import { flushThrottle } from './helpers/throttle.js';

type Minted = { id: string; accessToken: string };

describe('POST /bookings (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let organizer: Minted;
  let customer: Minted;
  let event: Awaited<ReturnType<typeof createEvent>>;

  const vip = () => event.tiers.find((t) => t.name === 'VIP')!;
  const book = (body: Record<string, unknown>, token = customer.accessToken) =>
    request(app.getHttpServer())
      .post('/api/v1/bookings')
      .set('Authorization', `Bearer ${token}`)
      .send(body);
  const tierRow = (id = vip().id) => prisma.ticketTier.findUniqueOrThrow({ where: { id } });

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

  it('holds seats: 201 PENDING, reserved = qty, expiresAt about now + HOLD_TTL_MINUTES', async () => {
    const before = Date.now();
    const res = await book({ tierId: vip().id, quantity: 3 }).expect(201);
    expect(res.body).toEqual({
      id: expect.any(String),
      status: 'PENDING',
      eventId: event.id,
      tierId: vip().id,
      quantity: 3,
      unitPriceCents: 10000,
      discountCents: 0,
      totalCents: 30000,
      expiresAt: expect.any(String),
      refundCents: 0,
    });
    const expiresAt = new Date(res.body.expiresAt).getTime();
    expect(expiresAt).toBeGreaterThanOrEqual(before + 10 * 60_000 - 1000);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 10 * 60_000 + 1000);

    const tier = await tierRow();
    expect(tier).toMatchObject({ reserved: 3, sold: 0 });
    const row = await prisma.booking.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(row).toMatchObject({
      userId: customer.id,
      status: BookingStatus.PENDING,
      totalCents: 30000,
      promoCodeId: null,
    });
  });

  it('applies a promo code case-insensitively and claims one use', async () => {
    const promo = await createPromo(prisma, event.id, {
      code: 'SAVE20',
      discountValue: 20,
      maxUses: 3,
    });
    const res = await book({ tierId: vip().id, quantity: 2, promoCode: 'save20' }).expect(201);
    expect(res.body).toMatchObject({
      unitPriceCents: 10000,
      discountCents: 4000,
      totalCents: 16000,
      promoCode: 'SAVE20',
    });
    const after = await prisma.promoCode.findUniqueOrThrow({ where: { id: promo.id } });
    expect(after.usedCount).toBe(1);
    const row = await prisma.booking.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(row.promoCodeId).toBe(promo.id);
  });

  it.each([
    ['quantity 11', { quantity: 11 }],
    ['quantity 0', { quantity: 0 }],
    ['fractional quantity', { quantity: 1.5 }],
    ['missing tierId', { tierId: undefined }],
    ['non-uuid tierId', { tierId: 'abc' }],
    ['null promoCode', { promoCode: null }],
    ['malformed promoCode', { promoCode: 'a b' }],
    ['unknown field', { extra: 1 }],
  ])('rejects %s with 400 and holds nothing', async (_, over) => {
    const res = await book({ tierId: vip().id, quantity: 1, ...over }).expect(400);
    expect(res.body).toMatchObject({ statusCode: 400, error: 'Bad Request' });
    expect((await tierRow()).reserved).toBe(0);
  });

  it('second hold on the same event -> 409, counters unchanged', async () => {
    const promo = await createPromo(prisma, event.id, { code: 'SAVE20', discountValue: 20 });
    await book({ tierId: vip().id, quantity: 2, promoCode: 'SAVE20' }).expect(201);
    const regular = event.tiers.find((t) => t.name === 'Regular')!;

    const res = await book({ tierId: regular.id, quantity: 1, promoCode: 'SAVE20' }).expect(409);
    expect(res.body.message).toBe('You already have a pending booking for this event');
    expect((await tierRow()).reserved).toBe(2);
    expect((await tierRow(regular.id)).reserved).toBe(0);
    expect((await prisma.promoCode.findUniqueOrThrow({ where: { id: promo.id } })).usedCount).toBe(
      1,
    );
    expect(await prisma.booking.count()).toBe(1);
  });

  it('a pending hold on another event does not block', async () => {
    const other = await createEvent(prisma, organizer.id);
    await book({ tierId: vip().id, quantity: 1 }).expect(201);
    await book({ tierId: other.tiers[0].id, quantity: 1 }).expect(201);
  });

  it('not enough tickets -> 409, nothing reserved, promo use not consumed', async () => {
    event = await createEvent(prisma, organizer.id, {
      tiers: [{ name: 'VIP', priceCents: 10000, capacity: 5, sold: 3, reserved: 1 }],
    });
    const promo = await createPromo(prisma, event.id, { code: 'SAVE20' });
    const res = await book({ tierId: vip().id, quantity: 2, promoCode: 'SAVE20' }).expect(409);
    expect(res.body.message).toBe('Not enough tickets available');
    expect(await tierRow()).toMatchObject({ sold: 3, reserved: 1 });
    expect((await prisma.promoCode.findUniqueOrThrow({ where: { id: promo.id } })).usedCount).toBe(
      0,
    );
    await book({ tierId: vip().id, quantity: 1 }).expect(201);
  });

  it('promo usage limit reached -> 409, no seats reserved', async () => {
    await createPromo(prisma, event.id, { code: 'GONE', maxUses: 2, usedCount: 2 });
    const res = await book({ tierId: vip().id, quantity: 1, promoCode: 'GONE' }).expect(409);
    expect(res.body.message).toBe('Promo code usage limit reached');
    expect((await tierRow()).reserved).toBe(0);
    expect(await prisma.booking.count()).toBe(0);
  });

  it('invalid promo code -> 422, no seats reserved', async () => {
    const res = await book({ tierId: vip().id, quantity: 1, promoCode: 'NOPE' }).expect(422);
    expect(res.body.message).toBe('Invalid promo code');
    expect((await tierRow()).reserved).toBe(0);
  });

  it.each([
    ['DRAFT', { status: EventStatus.DRAFT }],
    ['CANCELLED', { status: EventStatus.CANCELLED }],
    ['already started', { startsAt: new Date(Date.now() - 60_000) }],
  ])('%s event -> 422, nothing reserved', async (_, opts) => {
    event = await createEvent(prisma, organizer.id, opts);
    const res = await book({ tierId: vip().id, quantity: 1 }).expect(422);
    expect(res.body.message).toBe('Event is not available for booking');
    expect((await tierRow()).reserved).toBe(0);
  });

  it('unknown tier -> 404', async () => {
    const res = await book({ tierId: '01900000-0000-7000-8000-000000000000', quantity: 1 }).expect(
      404,
    );
    expect(res.body.message).toBe('Ticket tier not found');
  });

  it('10 tickets at the maximum tier price fit the int4 total', async () => {
    event = await createEvent(prisma, organizer.id, {
      tiers: [{ name: 'VIP', priceCents: 10_000_000, capacity: 10 }],
    });
    const res = await book({ tierId: vip().id, quantity: 10 }).expect(201);
    expect(res.body).toMatchObject({ unitPriceCents: 10_000_000, totalCents: 100_000_000 });
  });

  it('organizer and admin -> 403; no token -> 401', async () => {
    const [admin] = await mintUsers(app, prisma, 1, Role.ADMIN);
    await book({ tierId: vip().id, quantity: 1 }, organizer.accessToken).expect(403);
    await book({ tierId: vip().id, quantity: 1 }, admin.accessToken).expect(403);
    await request(app.getHttpServer())
      .post('/api/v1/bookings')
      .send({ tierId: vip().id, quantity: 1 })
      .expect(401);
    expect((await tierRow()).reserved).toBe(0);
  });
});
