import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { EventStatus, Role } from '../src/generated/prisma/client.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { bootTestApp, registerAndLogin, type LoggedIn } from './helpers/app.js';
import { resetDb } from './helpers/db.js';
import { createEvent } from './helpers/factories.js';
import { flushThrottle } from './helpers/throttle.js';

describe('events and tiers (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let orgA: LoggedIn;
  let orgB: LoggedIn;
  let admin: LoggedIn;
  let customer: LoggedIn;

  const api = () => request(app.getHttpServer());
  const auth = (u: LoggedIn) => ({ Authorization: `Bearer ${u.accessToken}` });
  const future = (days = 30) => new Date(Date.now() + days * 86_400_000).toISOString();
  const body = (over: Record<string, unknown> = {}) => ({
    title: 'Rock Night',
    description: 'Loud',
    venue: 'Main Hall',
    venueCapacity: 100,
    startsAt: future(),
    ...over,
  });
  const createViaApi = async (u = orgA, over: Record<string, unknown> = {}) =>
    (await api().post('/api/v1/events').set(auth(u)).send(body(over)).expect(201)).body;
  const addTier = (u: LoggedIn, id: string, t: Record<string, unknown>) =>
    api().post(`/api/v1/events/${id}/tiers`).set(auth(u)).send(t);

  beforeAll(async () => {
    ({ app, prisma } = await bootTestApp());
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
  });

  describe('creation and roles', () => {
    it('forbids customers and anonymous users, creates DRAFT for organizers', async () => {
      await api().post('/api/v1/events').send(body()).expect(401);
      await api().post('/api/v1/events').set(auth(customer)).send(body()).expect(403);
      const ev = await createViaApi();
      expect(ev).toMatchObject({ status: 'DRAFT', organizerId: orgA.user.id, venueCapacity: 100 });
    });

    it('validates the body (400)', async () => {
      const post = (b: object) => api().post('/api/v1/events').set(auth(orgA)).send(b);
      await post({}).expect(400);
      await post(body({ venueCapacity: 0 })).expect(400);
      await post(body({ venueCapacity: 100001 })).expect(400);
      await post(body({ startsAt: 'not-a-date' })).expect(400);
      await post(body({ startsAt: new Date(Date.now() - 1000).toISOString() })).expect(400);
      await post(body({ extra: 1 })).expect(400);
    });
  });

  describe('tiers and capacity', () => {
    it('creates VIP(20)/Regular(80) on venue 100 with available; rejects sum 101 (422)', async () => {
      const ev = await createViaApi();
      const vip = await addTier(orgA, ev.id, {
        name: 'VIP',
        priceCents: 10000,
        capacity: 20,
      }).expect(201);
      expect(vip.body).toMatchObject({
        name: 'VIP',
        capacity: 20,
        sold: 0,
        reserved: 0,
        available: 20,
      });
      await addTier(orgA, ev.id, { name: 'Regular', priceCents: 5000, capacity: 80 }).expect(201);
      await addTier(orgA, ev.id, { name: 'Extra', priceCents: 100, capacity: 1 }).expect(422);
    });

    it('duplicate tier name is 409; invalid tier body is 400', async () => {
      const ev = await createViaApi();
      await addTier(orgA, ev.id, { name: 'VIP', priceCents: 1, capacity: 5 }).expect(201);
      await addTier(orgA, ev.id, { name: 'VIP', priceCents: 1, capacity: 5 }).expect(409);
      await addTier(orgA, ev.id, { name: 'X', priceCents: -1, capacity: 5 }).expect(400);
      await addTier(orgA, ev.id, { name: 'X', priceCents: 1, capacity: 0 }).expect(400);
      await addTier(orgA, ev.id, { name: 'X', priceCents: 10_000_001, capacity: 5 }).expect(400);
      await addTier(orgA, ev.id, { name: 'Max', priceCents: 10_000_000, capacity: 5 }).expect(201);
    });

    it('concurrent tier creation cannot exceed venue capacity', async () => {
      const ev = await createViaApi(orgA, { venueCapacity: 100 });
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          addTier(orgA, ev.id, { name: `T${i}`, priceCents: 1, capacity: 30 }),
        ),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(3);
      expect(results.filter((r) => r.status === 422)).toHaveLength(7);
      const sum = await prisma.ticketTier.aggregate({ _sum: { capacity: true } });
      expect(sum._sum.capacity).toBe(90);
    });

    it('tier capacity cannot drop below sold + reserved (422), and increases are re-checked against the venue', async () => {
      const ev = await createEvent(prisma, orgA.user.id, {
        status: EventStatus.DRAFT,
        tiers: [
          { name: 'VIP', priceCents: 100, capacity: 20, sold: 5, reserved: 3 },
          { name: 'Regular', priceCents: 50, capacity: 70 },
        ],
      });
      const vip = ev.tiers.find((t) => t.name === 'VIP')!;
      const patch = (cap: number) =>
        api()
          .patch(`/api/v1/events/${ev.id}/tiers/${vip.id}`)
          .set(auth(orgA))
          .send({ capacity: cap });
      await patch(7).expect(422);
      const ok = await patch(8).expect(200);
      expect(ok.body).toMatchObject({ capacity: 8, available: 0 });
      await patch(31).expect(422); // 31 + 70 > 100
      await patch(30).expect(200);
      await api()
        .patch(`/api/v1/events/${ev.id}/tiers/${vip.id}`)
        .set(auth(orgA))
        .send({ priceCents: 10_000_001 })
        .expect(400);
      await api()
        .patch(`/api/v1/events/${ev.id}/tiers/${vip.id}`)
        .set(auth(orgB))
        .send({ capacity: 10 })
        .expect(403);
    });

    it('unknown tier is 404; renaming into an existing name is 409', async () => {
      const ev = await createEvent(prisma, orgA.user.id, { status: EventStatus.DRAFT });
      await api()
        .patch(`/api/v1/events/${ev.id}/tiers/0198d3c0-0000-7000-8000-000000000000`)
        .set(auth(orgA))
        .send({ name: 'Z' })
        .expect(404);
      const vip = ev.tiers.find((t) => t.name === 'VIP')!;
      await api()
        .patch(`/api/v1/events/${ev.id}/tiers/${vip.id}`)
        .set(auth(orgA))
        .send({ name: 'Regular' })
        .expect(409);
    });
  });

  describe('ownership', () => {
    it('organizer B cannot edit, add tiers to or publish organizer A event (403); admin can', async () => {
      const ev = await createViaApi();
      await api()
        .patch(`/api/v1/events/${ev.id}`)
        .set(auth(orgB))
        .send({ title: 'Hijack' })
        .expect(403);
      await addTier(orgB, ev.id, { name: 'VIP', priceCents: 1, capacity: 1 }).expect(403);
      await api().post(`/api/v1/events/${ev.id}/publish`).set(auth(orgB)).expect(403);
      await api()
        .patch(`/api/v1/events/${ev.id}`)
        .set(auth(admin))
        .send({ title: 'Admin edit' })
        .expect(200);
      await api()
        .patch(`/api/v1/events/${ev.id}`)
        .set(auth(customer))
        .send({ title: 'x' })
        .expect(403);
    });

    it('unknown event is 404 on write routes', async () => {
      await api()
        .patch('/api/v1/events/0198d3c0-0000-7000-8000-000000000000')
        .set(auth(orgA))
        .send({ title: 'x' })
        .expect(404);
    });
  });

  describe('PATCH /events/:id', () => {
    it('edits venueCapacity/startsAt only while DRAFT, never below tier sum, cancelled is immutable', async () => {
      const ev = await createViaApi();
      await addTier(orgA, ev.id, { name: 'VIP', priceCents: 1, capacity: 60 }).expect(201);
      const patch = (b: object) => api().patch(`/api/v1/events/${ev.id}`).set(auth(orgA)).send(b);
      await patch({ venueCapacity: 59 }).expect(422);
      await patch({ venueCapacity: 60, title: 'Smaller' }).expect(200);
      await patch({ startsAt: new Date(Date.now() - 5000).toISOString() }).expect(400);

      await api().post(`/api/v1/events/${ev.id}/publish`).set(auth(orgA)).expect(200);
      await patch({ title: 'New title', venue: 'Elsewhere', description: 'd' }).expect(200);
      await patch({ venueCapacity: 70 }).expect(422);
      await patch({ startsAt: future(40) }).expect(422);

      await prisma.event.update({ where: { id: ev.id }, data: { status: EventStatus.CANCELLED } });
      await patch({ title: 'Nope' }).expect(422);
      await addTier(orgA, ev.id, { name: 'Late', priceCents: 1, capacity: 1 }).expect(422);
    });
  });

  describe('null fields in PATCH bodies', () => {
    it('are rejected with 400 for events and tiers', async () => {
      const ev = await createEvent(prisma, orgA.user.id, { status: EventStatus.DRAFT });
      const tier = ev.tiers[0];
      const patchEvent = (b: object) =>
        api().patch(`/api/v1/events/${ev.id}`).set(auth(orgA)).send(b);
      const patchTier = (b: object) =>
        api().patch(`/api/v1/events/${ev.id}/tiers/${tier.id}`).set(auth(orgA)).send(b);
      for (const f of ['title', 'description', 'venue', 'venueCapacity', 'startsAt']) {
        const res = await patchEvent({ [f]: null }).expect(400);
        expect(res.body).toMatchObject({ statusCode: 400, error: 'Bad Request' });
        expect(res.body.requestId).toBeDefined();
      }
      for (const f of ['name', 'priceCents', 'capacity']) {
        await patchTier({ [f]: null }).expect(400);
      }
      await patchEvent({}).expect(200);
    });
  });

  describe('publish', () => {
    it('needs at least one tier (422), publishes once, second publish is 409', async () => {
      const ev = await createViaApi();
      const pub = () => api().post(`/api/v1/events/${ev.id}/publish`).set(auth(orgA));
      await pub().expect(422);
      await addTier(orgA, ev.id, { name: 'VIP', priceCents: 1, capacity: 5 }).expect(201);
      const res = await pub().expect(200);
      expect(res.body.status).toBe('PUBLISHED');
      await pub().expect(409);
    });

    it('rejects publish when startsAt has passed (422)', async () => {
      const ev = await createEvent(prisma, orgA.user.id, {
        status: EventStatus.DRAFT,
        startsAt: new Date(Date.now() - 60_000),
      });
      await api().post(`/api/v1/events/${ev.id}/publish`).set(auth(orgA)).expect(422);
    });
  });

  describe('public listing', () => {
    it('lists only PUBLISHED upcoming events, sorted by startsAt, with minPriceCents and available', async () => {
      await createEvent(prisma, orgA.user.id, { status: EventStatus.DRAFT, title: 'Draft' });
      await createEvent(prisma, orgA.user.id, {
        status: EventStatus.CANCELLED,
        title: 'Cancelled',
      });
      await createEvent(prisma, orgA.user.id, {
        title: 'Past',
        startsAt: new Date(Date.now() - 86_400_000),
      });
      await createEvent(prisma, orgA.user.id, {
        title: 'Later',
        startsAt: new Date(Date.now() + 50 * 86_400_000),
      });
      await createEvent(prisma, orgB.user.id, {
        title: 'Sooner',
        startsAt: new Date(Date.now() + 10 * 86_400_000),
        tiers: [
          { name: 'VIP', priceCents: 9000, capacity: 10, sold: 4, reserved: 1 },
          { name: 'GA', priceCents: 2500, capacity: 40, sold: 0, reserved: 0 },
        ],
      });
      const res = await api().get('/api/v1/events').expect(200);
      expect(res.body).toMatchObject({ page: 1, limit: 20, total: 2 });
      expect(res.body.items.map((e: { title: string }) => e.title)).toEqual(['Sooner', 'Later']);
      expect(res.body.items[0]).toMatchObject({ minPriceCents: 2500, available: 45 });
      expect(res.body.items[0].tiers).toBeUndefined();
    });

    it('filters by q (title or venue, case-insensitive) and from/to', async () => {
      const d = (n: number) => new Date(Date.now() + n * 86_400_000);
      await createEvent(prisma, orgA.user.id, {
        title: 'Jazz Evening',
        venue: 'Blue Room',
        startsAt: d(5),
      });
      await createEvent(prisma, orgA.user.id, {
        title: 'Metal',
        venue: 'JAZZ Cellar',
        startsAt: d(15),
      });
      await createEvent(prisma, orgA.user.id, { title: 'Folk', venue: 'Barn', startsAt: d(25) });
      const titles = async (qs: string) =>
        (await api().get(`/api/v1/events?${qs}`).expect(200)).body.items.map(
          (e: { title: string }) => e.title,
        );
      expect(await titles('q=jazz')).toEqual(['Jazz Evening', 'Metal']);
      expect(await titles('q=BARN')).toEqual(['Folk']);
      expect(await titles(`from=${encodeURIComponent(d(10).toISOString())}`)).toEqual([
        'Metal',
        'Folk',
      ]);
      expect(await titles(`to=${encodeURIComponent(d(10).toISOString())}`)).toEqual([
        'Jazz Evening',
      ]);
      await api().get('/api/v1/events?from=garbage').expect(400);
    });

    it('paginates and validates page/limit', async () => {
      for (let i = 0; i < 3; i++) {
        await createEvent(prisma, orgA.user.id, {
          title: `E${i}`,
          startsAt: new Date(Date.now() + (i + 1) * 86_400_000),
        });
      }
      const p2 = await api().get('/api/v1/events?page=2&limit=2').expect(200);
      expect(p2.body).toMatchObject({ page: 2, limit: 2, total: 3 });
      expect(p2.body.items.map((e: { title: string }) => e.title)).toEqual(['E2']);
      await api().get('/api/v1/events?limit=100').expect(200);
      await api().get('/api/v1/events?limit=101').expect(400);
      await api().get('/api/v1/events?limit=0').expect(400);
      await api().get('/api/v1/events?page=0').expect(400);
      await api().get('/api/v1/events?page=100001').expect(400);
    });
  });

  describe('GET /events/:id', () => {
    it('shows tiers with available = capacity - sold - reserved for PUBLISHED, anonymously', async () => {
      const ev = await createEvent(prisma, orgA.user.id, {
        tiers: [{ name: 'VIP', priceCents: 100, capacity: 20, sold: 5, reserved: 3 }],
      });
      const res = await api().get(`/api/v1/events/${ev.id}`).expect(200);
      expect(res.body.tiers[0]).toMatchObject({ name: 'VIP', available: 12 });
    });

    it('hides DRAFT/CANCELLED (404) from anonymous, customers and other organizers; owner and admin see them', async () => {
      const draft = await createEvent(prisma, orgA.user.id, { status: EventStatus.DRAFT });
      const cancelled = await createEvent(prisma, orgA.user.id, { status: EventStatus.CANCELLED });
      for (const ev of [draft, cancelled]) {
        const url = `/api/v1/events/${ev.id}`;
        await api().get(url).expect(404);
        await api().get(url).set(auth(customer)).expect(404);
        await api().get(url).set(auth(orgB)).expect(404);
        await api().get(url).set('Authorization', 'Bearer garbage').expect(404);
        const own = await api().get(url).set(auth(orgA)).expect(200);
        expect(own.body.status).toBe(ev.status);
        await api().get(url).set(auth(admin)).expect(200);
      }
    });

    it('a bad token on the public route is treated as anonymous; unknown id is 404', async () => {
      const ev = await createEvent(prisma, orgA.user.id);
      await api().get(`/api/v1/events/${ev.id}`).set('Authorization', 'Bearer garbage').expect(200);
      await api().get('/api/v1/events/0198d3c0-0000-7000-8000-000000000000').expect(404);
    });
  });

  describe('GET /organizer/events', () => {
    it("lists only the caller's events in every status; customers are forbidden", async () => {
      await createEvent(prisma, orgA.user.id, { status: EventStatus.DRAFT, title: 'A-draft' });
      await createEvent(prisma, orgA.user.id, { title: 'A-pub' });
      await createEvent(prisma, orgB.user.id, { title: 'B-pub' });
      const res = await api().get('/api/v1/organizer/events').set(auth(orgA)).expect(200);
      expect(res.body.map((e: { title: string }) => e.title).sort()).toEqual(['A-draft', 'A-pub']);
      await api().get('/api/v1/organizer/events').set(auth(customer)).expect(403);
      await api().get('/api/v1/organizer/events').expect(401);
    });
  });
});
