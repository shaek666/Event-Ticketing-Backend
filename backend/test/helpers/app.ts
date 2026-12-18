import type { INestApplication } from '@nestjs/common';
import argon2 from 'argon2';
import request from 'supertest';
import { createApp } from '../../src/bootstrap.js';
import { Role } from '../../src/generated/prisma/client.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';

export interface TestApp {
  app: INestApplication;
  prisma: PrismaService;
}

export interface LoggedIn {
  accessToken: string;
  user: { id: string; email: string; name: string; role: Role };
  /** Raw `rt=...` cookie pair, ready for `.set('Cookie', cookie)`. */
  cookie: string;
}

let counter = 0;

export async function bootTestApp(): Promise<TestApp> {
  const app = await createApp();
  await app.init();
  return { app, prisma: app.get(PrismaService) };
}

/**
 * Creates a user and logs in over HTTP. CUSTOMER goes through POST /auth/register;
 * ORGANIZER/ADMIN are inserted directly (register always creates CUSTOMER) then log in.
 */
export async function registerAndLogin(
  app: INestApplication,
  prisma: PrismaService,
  role: Role = Role.CUSTOMER,
  overrides: { email?: string; password?: string; name?: string } = {},
): Promise<LoggedIn> {
  counter += 1;
  const email = overrides.email ?? `user${counter}-${Date.now()}@example.com`;
  const password = overrides.password ?? 'correct-horse-battery';
  const name = overrides.name ?? `Test ${role} ${counter}`;
  const server = app.getHttpServer();

  let res: request.Response;
  if (role === Role.CUSTOMER) {
    res = await request(server).post('/api/v1/auth/register').send({ email, password, name });
  } else {
    await prisma.user.create({
      data: {
        email,
        name,
        role,
        passwordHash: await argon2.hash(password, { type: argon2.argon2id }),
      },
    });
    res = await request(server).post('/api/v1/auth/login').send({ email, password });
  }
  if (res.status !== 200 && res.status !== 201) {
    throw new Error(`registerAndLogin failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  const setCookie = res.headers['set-cookie'] as unknown as string[] | undefined;
  const cookie = setCookie?.find((c) => c.startsWith('rt='))?.split(';')[0] ?? '';
  return { accessToken: res.body.accessToken, user: res.body.user, cookie };
}
