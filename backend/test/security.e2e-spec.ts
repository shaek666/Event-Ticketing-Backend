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

  it('does not throttle health endpoints', async () => {
    for (let i = 0; i < 15; i++) {
      await request(app.getHttpServer()).get('/api/v1/health/live').expect(200);
    }
  });

  it('keys authenticated traffic by user, ignoring forged tokens', async () => {
    const a = await registerAndLogin(app, prisma);
    for (let i = 0; i < 10; i++) {
      await request(app.getHttpServer())
        .post('/api/v1/auth/refresh')
        .set('Authorization', `Bearer ${a.accessToken}`)
        .expect(401);
    }
    // same user over the limit; an anonymous caller (same IP) has its own ip bucket (also hit by register above)
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Authorization', `Bearer ${a.accessToken}`)
      .expect(429);
    // forged token falls back to the IP bucket, which is untouched by the user-keyed requests
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Authorization', 'Bearer not.a.jwt')
      .expect(401);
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
