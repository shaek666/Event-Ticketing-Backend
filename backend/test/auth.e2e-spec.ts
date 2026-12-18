import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Role } from '../src/generated/prisma/client.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { resetDb } from './helpers/db.js';
import { flushThrottle } from './helpers/throttle.js';
import { bootTestApp, registerAndLogin } from './helpers/app.js';

describe('auth (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const body = { email: 'Ada@Example.com', password: 'correct-horse-battery', name: 'Ada' };

  beforeAll(async () => {
    ({ app, prisma } = await bootTestApp());
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDb(prisma);
    await flushThrottle();
  });

  describe('register', () => {
    it('creates a CUSTOMER, lowercases email, never leaks passwordHash, sets rt cookie', async () => {
      const res = await api().post('/api/v1/auth/register').send(body).expect(201);
      expect(res.body.user).toEqual({
        id: expect.any(String),
        email: 'ada@example.com',
        name: 'Ada',
        role: 'CUSTOMER',
      });
      expect(res.body.accessToken).toEqual(expect.any(String));
      expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|password/i);
      expect(res.body.refreshToken).toBeUndefined();

      const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
        c.startsWith('rt='),
      )!;
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Strict/i);
      expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
      expect(cookie).toMatch(/Max-Age=604800/);
      expect(cookie).not.toMatch(/Secure/i); // NODE_ENV=test

      const rows = await prisma.refreshToken.findMany();
      expect(rows).toHaveLength(1);
      expect(rows[0].tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(rows[0].expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
    });

    it('stores an argon2id hash, not the password', async () => {
      await api().post('/api/v1/auth/register').send(body).expect(201);
      const user = await prisma.user.findUniqueOrThrow({ where: { email: 'ada@example.com' } });
      expect(user.passwordHash).toMatch(/^\$argon2id\$/);
    });

    it('409 on duplicate email (case-insensitive)', async () => {
      await api().post('/api/v1/auth/register').send(body).expect(201);
      const res = await api()
        .post('/api/v1/auth/register')
        .send({ ...body, email: 'ada@example.com' })
        .expect(409);
      expect(res.body.statusCode).toBe(409);
    });

    it('400 when body tries to set role', async () => {
      await api()
        .post('/api/v1/auth/register')
        .send({ ...body, role: 'ADMIN' })
        .expect(400);
    });

    it.each([
      ['short password', { password: 'short' }],
      ['password over 128 chars', { password: 'x'.repeat(129) }],
      ['bad email', { email: 'nope' }],
      ['empty name', { name: '' }],
      ['name over 80 chars', { name: 'n'.repeat(81) }],
    ])('400 on %s', async (_label, patch) => {
      await api()
        .post('/api/v1/auth/register')
        .send({ ...body, ...patch })
        .expect(400);
    });
  });

  describe('login', () => {
    beforeEach(async () => {
      await api().post('/api/v1/auth/register').send(body).expect(201);
    });

    it('returns token, user and rt cookie (email case-insensitive)', async () => {
      const res = await api()
        .post('/api/v1/auth/login')
        .send({ email: 'ADA@example.com', password: body.password })
        .expect(200);
      expect(res.body.user.email).toBe('ada@example.com');
      expect(res.body.accessToken).toEqual(expect.any(String));
      expect(JSON.stringify(res.body)).not.toMatch(/passwordHash/);
      expect(
        (res.headers['set-cookie'] as unknown as string[]).some((c) => c.startsWith('rt=')),
      ).toBe(true);
    });

    it('401 Invalid credentials for wrong password and for unknown email (same message)', async () => {
      const wrong = await api()
        .post('/api/v1/auth/login')
        .send({ email: body.email, password: 'wrong-password-1' })
        .expect(401);
      const unknown = await api()
        .post('/api/v1/auth/login')
        .send({ email: 'ghost@example.com', password: 'wrong-password-1' })
        .expect(401);
      expect(wrong.body.message).toBe('Invalid credentials');
      expect(unknown.body.message).toBe('Invalid credentials');
    });
  });

  describe('me and roles', () => {
    it('GET /auth/me: 401 without token, 401 with garbage token, 200 with token', async () => {
      await api().get('/api/v1/auth/me').expect(401);
      await api().get('/api/v1/auth/me').set('Authorization', 'Bearer garbage').expect(401);
      const { accessToken, user } = await registerAndLogin(app, prisma);
      const res = await api()
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
      expect(res.body).toEqual({
        id: user.id,
        email: user.email,
        name: user.name,
        role: 'CUSTOMER',
      });
    });

    it('rejects a token signed with another secret', async () => {
      const { JwtService } = await import('@nestjs/jwt');
      const forged = await new JwtService().signAsync(
        { sub: '00000000-0000-0000-0000-000000000000', role: 'ADMIN' },
        { secret: 'x'.repeat(40) },
      );
      await api().get('/api/v1/auth/me').set('Authorization', `Bearer ${forged}`).expect(401);
    });

    it('health stays public', async () => {
      await api().get('/api/v1/health/live').expect(200);
    });

    it('CUSTOMER gets 403 on an ORGANIZER route; ORGANIZER and ADMIN pass the guard', async () => {
      const customer = await registerAndLogin(app, prisma, Role.CUSTOMER);
      const organizer = await registerAndLogin(app, prisma, Role.ORGANIZER);
      const admin = await registerAndLogin(app, prisma, Role.ADMIN);
      const post = (token: string) =>
        api().post('/api/v1/events').set('Authorization', `Bearer ${token}`).send({});
      await api().post('/api/v1/events').send({}).expect(401);
      await post(customer.accessToken).expect(403);
      // Past the role guard: an empty body is a validation error, not 401/403.
      await post(organizer.accessToken).expect(400);
      await post(admin.accessToken).expect(400);
    });
  });
});
