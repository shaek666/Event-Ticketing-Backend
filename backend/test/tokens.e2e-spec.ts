import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { sha256Hex, TokensService } from '../src/auth/tokens.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { bootTestApp, registerAndLogin } from './helpers/app.js';
import { resetDb } from './helpers/db.js';
import { flushThrottle } from './helpers/throttle.js';

const DAY = 86_400_000;

describe('refresh tokens (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let tokens: TokensService;
  const api = () => request(app.getHttpServer());

  const rawOf = (cookie: string) => cookie.split('=')[1];
  const cookieOf = (res: request.Response): string =>
    (res.headers['set-cookie'] as unknown as string[])
      .find((c) => c.startsWith('rt='))!
      .split(';')[0];
  const refresh = (cookie: string) => api().post('/api/v1/auth/refresh').set('Cookie', cookie);

  beforeAll(async () => {
    ({ app, prisma } = await bootTestApp());
    tokens = app.get(TokensService);
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDb(prisma);
    await flushThrottle();
  });

  it('rt cookie value hashes (sha256 hex) to the stored tokenHash', async () => {
    const { cookie } = await registerAndLogin(app, prisma);
    const row = await prisma.refreshToken.findFirstOrThrow();
    expect(row.tokenHash).toBe(sha256Hex(rawOf(cookie)));
  });

  it('rotates: new pair + cookie, old row revoked, same family; returns accessToken and user', async () => {
    const { cookie, user } = await registerAndLogin(app, prisma);
    const res = await refresh(cookie).expect(200);
    expect(res.body.accessToken).toEqual(expect.any(String));
    expect(res.body.user).toEqual(user);
    const newCookie = cookieOf(res);
    expect(newCookie).not.toBe(cookie);

    const setCookie = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
      c.startsWith('rt='),
    )!;
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Strict/i);
    expect(setCookie).toMatch(/Path=\/api\/v1\/auth/);

    const oldRow = await prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: sha256Hex(rawOf(cookie)) },
    });
    const newRow = await prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: sha256Hex(rawOf(newCookie)) },
    });
    expect(oldRow.revokedAt).not.toBeNull();
    expect(newRow.revokedAt).toBeNull();
    expect(newRow.familyId).toBe(oldRow.familyId);

    await api()
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${res.body.accessToken}`)
      .expect(200);
  });

  it('reuse of a rotated token: 401 and the whole family (newest token) is revoked in the DB', async () => {
    const { cookie } = await registerAndLogin(app, prisma);
    const newCookie = cookieOf(await refresh(cookie).expect(200));

    await refresh(cookie).expect(401);

    const newRow = await prisma.refreshToken.findUniqueOrThrow({
      where: { tokenHash: sha256Hex(rawOf(newCookie)) },
    });
    expect(newRow.revokedAt).not.toBeNull();
    expect(await prisma.refreshToken.count({ where: { revokedAt: null } })).toBe(0);
    await refresh(newCookie).expect(401);
  });

  it('reuse detection leaves other families (other devices) untouched', async () => {
    const a = await registerAndLogin(app, prisma, undefined, { email: 'fam@example.com' });
    const b = await api()
      .post('/api/v1/auth/login')
      .send({ email: 'fam@example.com', password: 'correct-horse-battery' })
      .expect(200);
    const bCookie = cookieOf(b);
    await refresh(a.cookie).expect(200);
    await refresh(a.cookie).expect(401);
    await refresh(bCookie).expect(200);
  });

  it('concurrent double refresh with the same token: exactly one wins, family revoked', async () => {
    const { cookie } = await registerAndLogin(app, prisma);
    const results = await Promise.all([refresh(cookie), refresh(cookie)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(await prisma.refreshToken.count({ where: { revokedAt: null } })).toBe(0);
  });

  it('expired token: 401', async () => {
    const { cookie } = await registerAndLogin(app, prisma);
    await prisma.refreshToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    await refresh(cookie).expect(401);
  });

  it('missing or unknown cookie: 401', async () => {
    await api().post('/api/v1/auth/refresh').expect(401);
    await refresh('rt=not-a-real-token').expect(401);
  });

  describe('logout', () => {
    it('204, clears cookie on the same path, revokes the family; refresh then 401', async () => {
      const { cookie } = await registerAndLogin(app, prisma);
      const newCookie = cookieOf(await refresh(cookie).expect(200));

      const res = await api().post('/api/v1/auth/logout').set('Cookie', newCookie).expect(204);
      const cleared = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
        c.startsWith('rt='),
      )!;
      expect(cleared).toMatch(/Path=\/api\/v1\/auth/);
      expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970/);

      expect(await prisma.refreshToken.count({ where: { revokedAt: null } })).toBe(0);
      await refresh(newCookie).expect(401);
    });

    it('is idempotent: 204 without a cookie and with an unknown cookie', async () => {
      await api().post('/api/v1/auth/logout').expect(204);
      await api().post('/api/v1/auth/logout').set('Cookie', 'rt=unknown').expect(204);
    });
  });

  describe('purgeStale', () => {
    it('deletes tokens expired/revoked more than 7 days ago, keeps recent ones', async () => {
      const { user } = await registerAndLogin(app, prisma);
      await prisma.refreshToken.deleteMany();
      const mk = (data: { expiresAt: Date; revokedAt?: Date }) =>
        prisma.refreshToken.create({
          data: { userId: user.id, familyId: randomUUID(), tokenHash: randomUUID(), ...data },
        });
      const future = new Date(Date.now() + DAY);
      const revokedOld = await mk({ expiresAt: future, revokedAt: new Date(Date.now() - 8 * DAY) });
      const revokedRecent = await mk({
        expiresAt: future,
        revokedAt: new Date(Date.now() - 1 * DAY),
      });
      const expiredOld = await mk({ expiresAt: new Date(Date.now() - 8 * DAY) });
      const expiredRecent = await mk({ expiresAt: new Date(Date.now() - 1 * DAY) });
      const active = await mk({ expiresAt: future });

      const deleted = await tokens.purgeStale();
      expect(deleted).toBe(2);
      const left = (await prisma.refreshToken.findMany()).map((r) => r.id).sort();
      expect(left).toEqual([revokedRecent.id, expiredRecent.id, active.id].sort());
      expect(left).not.toContain(revokedOld.id);
      expect(left).not.toContain(expiredOld.id);
    });
  });

  describe('access JWT rejection on GET /auth/me', () => {
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

    it('rejects an expired access token', async () => {
      const { user } = await registerAndLogin(app, prisma);
      const jwt = app.get(JwtService);
      const expired = await jwt.signAsync({ sub: user.id, role: user.role }, { expiresIn: -10 });
      await api().get('/api/v1/auth/me').set('Authorization', `Bearer ${expired}`).expect(401);
    });

    it('rejects an alg:none token', async () => {
      const { user } = await registerAndLogin(app, prisma);
      const none = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
        sub: user.id,
        role: user.role,
        exp: Math.floor(Date.now() / 1000) + 600,
      })}.`;
      await api().get('/api/v1/auth/me').set('Authorization', `Bearer ${none}`).expect(401);
    });
  });
});
