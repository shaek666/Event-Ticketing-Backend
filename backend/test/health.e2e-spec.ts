import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createApp } from '../src/bootstrap.js';

describe('health and error envelope (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createApp();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/v1/health/live returns ok without touching dependencies', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health/live').expect(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('GET /api/v1/health/ready reports db and redis up', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health/ready').expect(200);
    expect(res.body).toEqual({ status: 'ok', db: 'up', redis: 'up' });
  });

  it('unknown routes return the error envelope with a matching request id', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/nope').expect(404);
    expect(Object.keys(res.body).sort()).toEqual(['error', 'message', 'requestId', 'statusCode']);
    expect(res.body.statusCode).toBe(404);
    expect(res.headers['x-request-id']).toBe(res.body.requestId);
  });

  it('honours an incoming UUID x-request-id and replaces an invalid one', async () => {
    const id = '3f1c6c1e-8a53-4c0e-9d56-0c6f6a1d2b11';
    const ok = await request(app.getHttpServer()).get('/api/v1/nope').set('x-request-id', id);
    expect(ok.body.requestId).toBe(id);
    const bad = await request(app.getHttpServer())
      .get('/api/v1/nope')
      .set('x-request-id', 'not-a-uuid');
    expect(bad.body.requestId).not.toBe('not-a-uuid');
    expect(bad.headers['x-request-id']).toBe(bad.body.requestId);
  });

  it('sets security headers and serves swagger docs', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health/live');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    await request(app.getHttpServer()).get('/api/docs').expect(200);
  });
});
