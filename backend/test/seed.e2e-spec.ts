import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { seed } from '../prisma/seed.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { bootTestApp } from './helpers/app.js';
import { resetDb } from './helpers/db.js';
import { flushThrottle } from './helpers/throttle.js';

describe('demo seed (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const counts = async () => ({
    users: await prisma.user.count(),
    events: await prisma.event.count(),
    tiers: await prisma.ticketTier.count(),
    promos: await prisma.promoCode.count(),
    bookings: await prisma.booking.count(),
  });

  beforeAll(async () => {
    ({ app, prisma } = await bootTestApp());
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await flushThrottle();
    await resetDb(prisma);
  });

  it('creates the demo data and a second run changes nothing', async () => {
    await seed(prisma);
    const first = await counts();
    expect(first).toEqual({ users: 8, events: 4, tiers: 7, promos: 2, bookings: 0 });

    await seed(prisma);
    expect(await counts()).toEqual(first);
  });

  it('seeds the documented events, promos and accounts', async () => {
    await seed(prisma);
    const winter = await prisma.event.findFirstOrThrow({
      where: { title: 'Winter Concert' },
      include: { tiers: true, promoCodes: true, organizer: true },
    });
    expect(winter.status).toBe('PUBLISHED');
    expect(winter.venueCapacity).toBe(100);
    expect(winter.organizer.email).toBe('org1@demo.test');
    const vip = winter.tiers.find((t) => t.name === 'VIP')!;
    expect(winter.tiers.map((t) => [t.name, t.capacity, t.priceCents, t.sold, t.reserved])).toEqual(
      expect.arrayContaining([
        ['VIP', 20, 500000, 0, 0],
        ['Regular', 80, 150000, 0, 0],
      ]),
    );
    const promos = Object.fromEntries(winter.promoCodes.map((p) => [p.code, p]));
    expect(promos.SAVE20).toMatchObject({
      discountType: 'PERCENT',
      discountValue: 20,
      maxUses: 50,
    });
    expect(promos.VIP500).toMatchObject({
      discountType: 'FIXED',
      discountValue: 50000,
      maxUses: 5,
      tierId: vip.id,
    });
    const flash = await prisma.event.findFirstOrThrow({
      where: { title: 'Flash Sale Demo' },
      include: { tiers: true },
    });
    expect(flash.tiers).toHaveLength(1);
    expect(flash.tiers[0].capacity).toBe(10);
    const comedy = await prisma.event.findFirstOrThrow({ where: { title: 'Comedy Night' } });
    const hours = (comedy.startsAt.getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(35);
    expect(hours).toBeLessThan(37);

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'org1@demo.test', password: 'Password123!' })
      .expect(200);
    expect(login.body.user.role).toBe('ORGANIZER');
    const adminLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'admin@demo.test', password: 'Password123!' })
      .expect(200);
    expect(adminLogin.body.user.role).toBe('ADMIN');
  });

  it('does not reset existing rows on re-run', async () => {
    await seed(prisma);
    await prisma.ticketTier.updateMany({ where: { name: 'VIP' }, data: { sold: 1 } });
    await seed(prisma);
    expect(await prisma.ticketTier.count({ where: { sold: 1 } })).toBe(
      await prisma.ticketTier.count({ where: { name: 'VIP' } }),
    );
  });

  it('refuses to run in production without the explicit override', async () => {
    const prev = { env: process.env.NODE_ENV, allow: process.env.SEED_ALLOW_PRODUCTION };
    process.env.NODE_ENV = 'production';
    delete process.env.SEED_ALLOW_PRODUCTION;
    try {
      await expect(seed(prisma)).rejects.toThrow(/production/);
      expect(await prisma.user.count()).toBe(0);
      process.env.SEED_ALLOW_PRODUCTION = 'true';
      await seed(prisma);
      expect(await prisma.user.count()).toBe(8);
    } finally {
      process.env.NODE_ENV = prev.env;
      if (prev.allow === undefined) delete process.env.SEED_ALLOW_PRODUCTION;
      else process.env.SEED_ALLOW_PRODUCTION = prev.allow;
    }
  });
});
