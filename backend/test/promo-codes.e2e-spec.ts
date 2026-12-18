import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { EventStatus, Role } from '../src/generated/prisma/client.js';
import { PromoCodesService } from '../src/events/promo-codes.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { bootTestApp, registerAndLogin, type LoggedIn } from './helpers/app.js';
import { resetDb } from './helpers/db.js';
import { createEvent, createPromo } from './helpers/factories.js';
import { flushThrottle } from './helpers/throttle.js';

describe('promo codes (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let promos: PromoCodesService;
  let orgA: LoggedIn;
  let orgB: LoggedIn;
  let admin: LoggedIn;
  let customer: LoggedIn;
  let event: Awaited<ReturnType<typeof createEvent>>;

  const api = () => request(app.getHttpServer());
  const auth = (u: LoggedIn) => ({ Authorization: `Bearer ${u.accessToken}` });
  const url = (id = event.id) => `/api/v1/events/${id}/promo-codes`;
  const post = (b: Record<string, unknown>, u = orgA, id = event.id) =>
    api().post(url(id)).set(auth(u)).send(b);
  const valid = (over: Record<string, unknown> = {}) => ({
    code: 'Summer-25',
    discountType: 'PERCENT',
    discountValue: 20,
    maxUses: 5,
    ...over,
  });
  const day = 86_400_000;

  beforeAll(async () => {
    ({ app, prisma } = await bootTestApp());
    promos = app.get(PromoCodesService);
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDb(prisma);
    await flushThrottle();
    orgA = await registerAndLogin(app, prisma, Role.ORGANIZER);
    orgB = await registerAndLogin(app, prisma, Role.ORGANIZER);
    admin = await registerAndLogin(app, prisma, Role.ADMIN);
    customer = await registerAndLogin(app, prisma, Role.CUSTOMER);
    event = await createEvent(prisma, orgA.user.id);
  });

  describe('create', () => {
    it('stores the code upper-cased and returns remaining', async () => {
      const res = await post(valid({ tierId: event.tiers[0].id })).expect(201);
      expect(res.body).toMatchObject({
        code: 'SUMMER-25',
        discountType: 'PERCENT',
        discountValue: 20,
        maxUses: 5,
        usedCount: 0,
        remaining: 5,
        tierId: event.tiers[0].id,
      });
    });

    it('rejects invalid bodies with 400', async () => {
      await post(valid({ discountValue: 150 })).expect(400);
      await post(valid({ discountValue: 0 })).expect(400);
      await post(valid({ discountType: 'FIXED', discountValue: 1.5 })).expect(400);
      await post(valid({ discountType: 'FIXED', discountValue: -5 })).expect(400);
      await post(valid({ discountType: 'FIXED', discountValue: 10_000_001 })).expect(400);
      await post(valid({ maxUses: 0 })).expect(400);
      await post(valid({ code: 'ab' })).expect(400);
      await post(valid({ code: 'x'.repeat(33) })).expect(400);
      await post(valid({ code: 'has space' })).expect(400);
      await post(valid({ discountType: 'BOGUS' })).expect(400);
      await post(valid({ tierId: 'nope' })).expect(400);
      await post(valid({ tierId: null })).expect(400);
      await post(valid({ validFrom: 'garbage' })).expect(400);
    });

    it('accepts FIXED above 100 and PERCENT 100', async () => {
      await post(valid({ code: 'FIX', discountType: 'FIXED', discountValue: 2500 })).expect(201);
      await post(valid({ code: 'FREE', discountValue: 100 })).expect(201);
    });

    it('requires validFrom < validUntil (400)', async () => {
      const t = Date.now();
      const from = new Date(t + day).toISOString();
      await post(valid({ validFrom: from, validUntil: from })).expect(400);
      await post(valid({ validFrom: from, validUntil: new Date(t).toISOString() })).expect(400);
      await post(
        valid({ validFrom: from, validUntil: new Date(t + 2 * day).toISOString() }),
      ).expect(201);
    });

    it('rejects duplicate codes case-insensitively with 409, but allows the same code on another event', async () => {
      await post(valid({ code: 'dupe' })).expect(201);
      await post(valid({ code: 'DUPE' })).expect(409);
      await post(valid({ code: 'Dupe' })).expect(409);
      const other = await createEvent(prisma, orgA.user.id);
      await post(valid({ code: 'dupe' }), orgA, other.id).expect(201);
    });

    it('rejects a tier from another event with 422', async () => {
      const other = await createEvent(prisma, orgA.user.id);
      await post(valid({ tierId: other.tiers[0].id })).expect(422);
    });

    it('rejects codes on a CANCELLED event with 422', async () => {
      const cancelled = await createEvent(prisma, orgA.user.id, {
        status: EventStatus.CANCELLED,
      });
      await post(valid(), orgA, cancelled.id).expect(422);
    });

    it('enforces auth, roles and ownership', async () => {
      await api().post(url()).send(valid()).expect(401);
      await post(valid(), customer).expect(403);
      await post(valid(), orgB).expect(403);
      await post(valid({ code: 'ADMINCODE' }), admin).expect(201);
      await post(valid(), orgA, '00000000-0000-4000-8000-000000000000').expect(404);
      await api()
        .post('/api/v1/events/not-a-uuid/promo-codes')
        .set(auth(orgA))
        .send(valid())
        .expect(400);
    });
  });

  describe('list', () => {
    it('shows usedCount, maxUses and remaining for owner and admin only', async () => {
      await createPromo(prisma, event.id, { code: 'A', maxUses: 5, usedCount: 2 });
      await createPromo(prisma, event.id, { code: 'B', maxUses: 3 });
      const res = await api().get(url()).set(auth(orgA)).expect(200);
      expect(res.body).toHaveLength(2);
      expect(res.body[0]).toMatchObject({ code: 'A', usedCount: 2, maxUses: 5, remaining: 3 });
      expect(res.body[1]).toMatchObject({ code: 'B', usedCount: 0, maxUses: 3, remaining: 3 });
      await api().get(url()).set(auth(admin)).expect(200);
      await api().get(url()).set(auth(orgB)).expect(403);
      await api().get(url()).set(auth(customer)).expect(403);
      await api().get(url()).expect(401);
    });

    it('shows usedCount 0 for a freshly created code', async () => {
      await post(valid()).expect(201);
      const res = await api().get(url()).set(auth(orgA)).expect(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].usedCount).toBe(0);
    });
  });

  describe('PromoCodesService.findApplicable', () => {
    const vip = () => event.tiers.find((t) => t.name === 'VIP')!;
    const regular = () => event.tiers.find((t) => t.name === 'Regular')!;

    it('returns the promo for a valid code, case-insensitively', async () => {
      const p = await createPromo(prisma, event.id, { code: 'SAVE10' });
      const found = await promos.findApplicable(event.id, 'save10', vip().id, new Date());
      expect(found.id).toBe(p.id);
    });

    it('accepts a tier-scoped code for its tier only', async () => {
      await createPromo(prisma, event.id, { code: 'VIPONLY', tierId: vip().id });
      await expect(
        promos.findApplicable(event.id, 'viponly', vip().id, new Date()),
      ).resolves.toBeDefined();
      await expect(
        promos.findApplicable(event.id, 'viponly', regular().id, new Date()),
      ).rejects.toMatchObject({ status: 422, message: 'Invalid promo code' });
    });

    it('rejects unknown codes and codes of another event', async () => {
      const other = await createEvent(prisma, orgA.user.id);
      await createPromo(prisma, other.id, { code: 'ELSEWHERE' });
      for (const code of ['NOPE', 'ELSEWHERE']) {
        await expect(
          promos.findApplicable(event.id, code, vip().id, new Date()),
        ).rejects.toMatchObject({ status: 422, message: 'Invalid promo code' });
      }
    });

    it('enforces the validity window (inclusive bounds)', async () => {
      const now = new Date();
      await createPromo(prisma, event.id, {
        code: 'FUTURE',
        validFrom: new Date(now.getTime() + day),
      });
      await createPromo(prisma, event.id, {
        code: 'PAST',
        validUntil: new Date(now.getTime() - day),
      });
      await createPromo(prisma, event.id, {
        code: 'WINDOW',
        validFrom: new Date(now.getTime() - day),
        validUntil: new Date(now.getTime() + day),
      });
      await expect(promos.findApplicable(event.id, 'FUTURE', vip().id, now)).rejects.toMatchObject({
        status: 422,
      });
      await expect(promos.findApplicable(event.id, 'PAST', vip().id, now)).rejects.toMatchObject({
        status: 422,
      });
      await expect(promos.findApplicable(event.id, 'WINDOW', vip().id, now)).resolves.toBeDefined();
      const start = new Date(now.getTime() - day);
      await expect(
        promos.findApplicable(event.id, 'WINDOW', vip().id, start),
      ).resolves.toBeDefined();
      await expect(
        promos.findApplicable(event.id, 'WINDOW', vip().id, new Date(start.getTime() - 1)),
      ).rejects.toMatchObject({ status: 422 });
      const edge = new Date(now.getTime() + day);
      await expect(
        promos.findApplicable(event.id, 'WINDOW', vip().id, edge),
      ).resolves.toBeDefined();
      await expect(
        promos.findApplicable(event.id, 'WINDOW', vip().id, new Date(edge.getTime() + 1)),
      ).rejects.toMatchObject({ status: 422 });
    });

    it('does not check usage (the booking claims atomically) and works inside a transaction', async () => {
      await createPromo(prisma, event.id, { code: 'USEDUP', maxUses: 1, usedCount: 1 });
      await expect(
        prisma.$transaction((tx) =>
          promos.findApplicable(event.id, 'USEDUP', vip().id, new Date(), tx),
        ),
      ).resolves.toMatchObject({ code: 'USEDUP', usedCount: 1 });
    });

    it('reads through the given transaction (sees a promo created in that uncommitted tx)', async () => {
      const found = await prisma.$transaction(async (tx) => {
        const created = await tx.promoCode.create({
          data: {
            eventId: event.id,
            code: 'INTX',
            discountType: 'PERCENT',
            discountValue: 10,
            maxUses: 1,
          },
        });
        const hit = await promos.findApplicable(event.id, 'intx', vip().id, new Date(), tx);
        expect(hit.id).toBe(created.id);
        return hit;
      });
      expect(found.code).toBe('INTX');
    });
  });
});
