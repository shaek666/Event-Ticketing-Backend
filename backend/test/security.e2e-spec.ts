import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { bootTestApp, registerAndLogin } from './helpers/app.js';
import { resetDb } from './helpers/db.js';
import { flushThrottle } from './helpers/throttle.js';

const login = (app: INestApplication, email = 'nobody@example.com') =>
  request(app.getHttpServer())
    .post('/api/v1/auth/login')
    .send({ email, password: 'wrong-password' });

describe('security (e2e)', () => {
  let app: INestApplication;
  let second: INestApplication;
  let prisma: Awaited<ReturnType<typeof bootTestApp>>['prisma'];

  beforeAll(async () => {
    ({ app, prisma } = await bootTestApp());
    ({ app: second } = await bootTestApp());
  });
  afterAll(async () => {
    await app.close();
    await second.close();
  });
  beforeEach(async () => {
    await resetDb(prisma);
    await flushThrottle();
  });

  it('429s the 11th login attempt with the standard error body', async () => {
    for (let i = 0; i < 10; i++) await login(app).expect(401);
    const res = await login(app).expect(429);
    expect(res.body).toEqual({
      statusCode: 429,
      error: 'Too Many Requests',
      message: expect.any(String),
      requestId: expect.any(String),
    });
    expect(res.headers['retry-after-auth']).toBeDefined();
  });

  it('shares the counter across two app instances on the same Redis', async () => {
    for (let i = 0; i < 6; i++) await login(app).expect(401);
    for (let i = 0; i < 4; i++) await login(second).expect(401); // attempts 7-10
    await login(second).expect(429); // 11th overall, on the other instance
    await login(app).expect(429);
  });

  it('does not apply the auth throttler to other routes', async () => {
    const { accessToken } = await registerAndLogin(app, prisma);
    for (let i = 0; i < 15; i++) {
      await request(app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
    }
  });

  it('keys the auth throttler by IP even when each request carries a valid token from a different account', async () => {
    const tokens: string[] = [];
    for (let i = 0; i < 4; i++) tokens.push((await registerAndLogin(app, prisma)).accessToken);
    await flushThrottle(); // registering consumed the register bucket; start login from zero
    for (let i = 0; i < 10; i++) {
      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Authorization', `Bearer ${tokens[i % tokens.length]}`)
        .send({ email: 'nobody@example.com', password: 'wrong-password' })
        .expect(401);
    }
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Authorization', `Bearer ${tokens[10 % tokens.length]}`)
      .send({ email: 'nobody@example.com', password: 'wrong-password' })
      .expect(429);
  });

  describe('with a low default limit', () => {
    let low: INestApplication;
    beforeAll(async () => {
      process.env.THROTTLE_LIMIT = '3';
      try {
        ({ app: low } = await bootTestApp());
      } finally {
        process.env.THROTTLE_LIMIT = '100000';
      }
    });
    afterAll(async () => {
      await low.close();
    });

    it('does not throttle health while other routes are throttled', async () => {
      const { accessToken } = await registerAndLogin(low, prisma);
      for (let i = 0; i < 10; i++) {
        await request(low.getHttpServer()).get('/api/v1/health/live').expect(200);
      }
      const me = () =>
        request(low.getHttpServer())
          .get('/api/v1/auth/me')
          .set('Authorization', `Bearer ${accessToken}`);
      for (let i = 0; i < 3; i++) await me().expect(200);
      await me().expect(429);
      await request(low.getHttpServer()).get('/api/v1/health/live').expect(200);
    });

    it('keys the default throttler per user', async () => {
      const a = await registerAndLogin(low, prisma);
      const b = await registerAndLogin(low, prisma);
      const me = (token: string) =>
        request(low.getHttpServer()).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
      for (let i = 0; i < 3; i++) await me(a.accessToken).expect(200);
      await me(a.accessToken).expect(429);
      await me(b.accessToken).expect(200); // same IP, separate user bucket
      await request(low.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', 'Bearer forged.token.here')
        .expect(401); // forged token is IP-keyed and not rejected by the throttler
    });
  });

  it('serves Swagger JSON with bearer and cookie auth and the auth paths', async () => {
    const res = await request(app.getHttpServer()).get('/api/docs-json').expect(200);
    expect(res.body.info.title).toBe('Event Ticketing API');
    expect(Object.keys(res.body.paths)).toContain('/api/v1/auth/login');
    expect(res.body.components.securitySchemes).toMatchObject({
      bearer: { type: 'http', scheme: 'bearer' },
      rt: { type: 'apiKey', in: 'cookie', name: 'rt' },
    });
    expect(
      res.body.paths['/api/v1/auth/login'].post.requestBody.content['application/json'].schema,
    ).toBeDefined();
    expect(res.body.components.schemas.LoginDto.properties).toHaveProperty('email');
  });

  it('serves Swagger UI whose assets are same-origin under the Helmet CSP', async () => {
    const res = await request(app.getHttpServer()).get('/api/docs').expect(200);
    expect(res.headers['content-security-policy']).toMatch(/script-src 'self'/);
    expect(res.text).not.toMatch(/<script>[^<]/); // no inline scripts that CSP would block
    const assets = [...res.text.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map((m) => m[1]);
    expect(assets.length).toBeGreaterThan(0);
    for (const asset of assets) {
      expect(asset.startsWith('http')).toBe(false);
      await request(app.getHttpServer())
        .get(new URL(asset, 'http://x/api/docs').pathname)
        .expect(200);
    }
  });

  it('sets security headers', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health/live').expect(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
