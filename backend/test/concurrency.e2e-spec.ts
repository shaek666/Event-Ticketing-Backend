import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Role } from '../src/generated/prisma/client.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { bootTestApp, mintUsers } from './helpers/app.js';
import { resetDb } from './helpers/db.js';
import { createEvent, createPromo } from './helpers/factories.js';
import { flushThrottle } from './helpers/throttle.js';

const CUSTOMERS = 50;

/**
 * Fires one booking request per customer at the same moment, over real HTTP on a listening port.
 * Every customer is distinct so the per-user throttler and the one-pending-hold rule never apply.
 */
describe('booking concurrency (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let baseUrl: string;
  let inFlight = 0;
  let maxInFlight = 0;

  beforeAll(async () => {
    ({ app, prisma } = await bootTestApp());
    await app.listen(0, '127.0.0.1');
    const server = app.getHttpServer() as Server;
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    server.on('request', (_req, res) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      res.on('close', () => (inFlight -= 1));
    });
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDb(prisma);
    await flushThrottle();
    maxInFlight = 0;
  });

  async function burst(tokens: string[], body: Record<string, unknown>) {
    const responses = await Promise.all(
      tokens.map((token) =>
        fetch(`${baseUrl}/api/v1/bookings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify(body),
        }).then(async (r) => ({
          status: r.status,
          body: (await r.json()) as { message?: string },
        })),
      ),
    );
    const count = (s: number) => responses.filter((r) => r.status === s).length;
    return { responses, count };
  }

  it(`${CUSTOMERS} customers race for 10 seats -> exactly 10 holds, no overbooking`, async () => {
    const [organizer] = await mintUsers(app, prisma, 1, Role.ORGANIZER);
    const event = await createEvent(prisma, organizer.id, {
      venueCapacity: 10,
      tiers: [{ name: 'Regular', priceCents: 5000, capacity: 10 }],
    });
    const tierId = event.tiers[0].id;
    const customers = await mintUsers(app, prisma, CUSTOMERS);

    const { responses, count } = await burst(
      customers.map((c) => c.accessToken),
      { tierId, quantity: 1 },
    );

    console.log(
      `[concurrency] seats: 201=${count(201)} 409=${count(409)} other=${
        CUSTOMERS - count(201) - count(409)
      } maxInFlight=${maxInFlight}`,
    );
    expect(count(201)).toBe(10);
    expect(count(409)).toBe(CUSTOMERS - 10);
    expect(
      responses
        .filter((r) => r.status === 409)
        .every((r) => r.body.message === 'Not enough tickets available'),
    ).toBe(true);
    const tier = await prisma.ticketTier.findUniqueOrThrow({ where: { id: tierId } });
    expect(tier).toMatchObject({ capacity: 10, reserved: 10, sold: 0 });
    expect(await prisma.booking.count({ where: { tierId } })).toBe(10);
  });

  it('one customer double-submits 5 holds at once -> 1 hold, the unique index maps to 409', async () => {
    const [organizer] = await mintUsers(app, prisma, 1, Role.ORGANIZER);
    const event = await createEvent(prisma, organizer.id);
    const tierId = event.tiers[0].id;
    const [customer] = await mintUsers(app, prisma, 1);

    const { responses, count } = await burst(Array(5).fill(customer.accessToken), {
      tierId,
      quantity: 2,
    });

    console.log(`[concurrency] same user: 201=${count(201)} 409=${count(409)}`);
    expect(count(201)).toBe(1);
    expect(count(409)).toBe(4);
    expect(
      responses
        .filter((r) => r.status === 409)
        .every((r) => r.body.message === 'You already have a pending booking for this event'),
    ).toBe(true);
    const tier = await prisma.ticketTier.findUniqueOrThrow({ where: { id: tierId } });
    expect(tier.reserved).toBe(2);
    expect(await prisma.booking.count({ where: { userId: customer.id } })).toBe(1);
  });

  it(`${CUSTOMERS} customers race for a promo with maxUses 5 -> exactly 5 claims`, async () => {
    const [organizer] = await mintUsers(app, prisma, 1, Role.ORGANIZER);
    const event = await createEvent(prisma, organizer.id, {
      tiers: [{ name: 'Regular', priceCents: 5000, capacity: 100 }],
    });
    const tierId = event.tiers[0].id;
    const promo = await createPromo(prisma, event.id, { code: 'RACE5', maxUses: 5 });
    const customers = await mintUsers(app, prisma, CUSTOMERS);

    const { responses, count } = await burst(
      customers.map((c) => c.accessToken),
      { tierId, quantity: 1, promoCode: 'race5' },
    );

    console.log(
      `[concurrency] promo: 201=${count(201)} 409=${count(409)} other=${
        CUSTOMERS - count(201) - count(409)
      } maxInFlight=${maxInFlight}`,
    );
    expect(count(201)).toBe(5);
    expect(count(409)).toBe(CUSTOMERS - 5);
    expect(
      responses
        .filter((r) => r.status === 409)
        .every((r) => r.body.message === 'Promo code usage limit reached'),
    ).toBe(true);
    const after = await prisma.promoCode.findUniqueOrThrow({ where: { id: promo.id } });
    expect(after.usedCount).toBe(5);
    const tier = await prisma.ticketTier.findUniqueOrThrow({ where: { id: tierId } });
    expect(tier.reserved).toBe(5);
    expect(await prisma.booking.count({ where: { promoCodeId: promo.id } })).toBe(5);
  });
});
