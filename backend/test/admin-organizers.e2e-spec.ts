import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Role } from '../src/generated/prisma/client.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { bootTestApp, mintUsers, registerAndLogin } from './helpers/app.js';
import { resetDb } from './helpers/db.js';
import { flushThrottle } from './helpers/throttle.js';

describe('admin creates organizers (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let admin: { id: string; accessToken: string };

  const body = {
    email: 'Org.New@Example.com',
    password: 'organizer-pass-1',
    name: 'New Organizer',
  };
  const post = (token?: string) => {
    const r = request(app.getHttpServer()).post('/api/v1/admin/organizers');
    return token ? r.set('Authorization', `Bearer ${token}`) : r;
  };

  beforeAll(async () => {
    ({ app, prisma } = await bootTestApp());
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await flushThrottle();
    await resetDb(prisma);
    [admin] = await mintUsers(app, prisma, 1, Role.ADMIN);
  });

  it('admin creates an ORGANIZER and the response never leaks the hash', async () => {
    const res = await post(admin.accessToken).send(body).expect(201);
    expect(res.body).toEqual({
      id: expect.any(String),
      email: 'org.new@example.com',
      name: 'New Organizer',
      role: 'ORGANIZER',
    });
    const row = await prisma.user.findUniqueOrThrow({ where: { email: 'org.new@example.com' } });
    expect(row.role).toBe(Role.ORGANIZER);
    expect(row.passwordHash.startsWith('$argon2id$')).toBe(true);
  });

  it('duplicate email (any case) is 409', async () => {
    await post(admin.accessToken).send(body).expect(201);
    await post(admin.accessToken)
      .send({ ...body, email: 'org.new@EXAMPLE.com' })
      .expect(409);
  });

  it('an existing customer email is 409', async () => {
    await registerAndLogin(app, prisma, Role.CUSTOMER, { email: 'cust@example.com' });
    await post(admin.accessToken)
      .send({ ...body, email: 'cust@example.com' })
      .expect(409);
  });

  it('organizers and customers get 403, anonymous 401', async () => {
    const [org] = await mintUsers(app, prisma, 1, Role.ORGANIZER);
    const [cust] = await mintUsers(app, prisma, 1, Role.CUSTOMER);
    await post(org.accessToken).send(body).expect(403);
    await post(cust.accessToken).send(body).expect(403);
    await post().send(body).expect(401);
    expect(await prisma.user.count({ where: { email: 'org.new@example.com' } })).toBe(0);
  });

  it('validates like register', async () => {
    const bad = [
      { ...body, email: 'not-an-email' },
      { ...body, password: 'short' },
      { ...body, password: 'x'.repeat(129) },
      { ...body, name: '' },
      { ...body, name: 'n'.repeat(81) },
      { email: body.email, password: body.password },
      { ...body, role: 'ADMIN' },
    ];
    for (const b of bad) await post(admin.accessToken).send(b).expect(400);
  });

  it('the created organizer can log in and create an event', async () => {
    await post(admin.accessToken).send(body).expect(201);
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'org.new@example.com', password: body.password })
      .expect(200);
    expect(login.body.user.role).toBe('ORGANIZER');
    await request(app.getHttpServer())
      .post('/api/v1/events')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .send({
        title: 'My First Event',
        description: 'd',
        venue: 'Hall',
        venueCapacity: 50,
        startsAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      })
      .expect(201);
  });
});
