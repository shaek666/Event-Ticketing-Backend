import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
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

/**
 * Inserts `n` users of `role` straight into the DB and signs their access JWTs with the app's
 * JwtService. Skips HTTP register/login (the auth throttler allows 10/min per IP), for tests that
 * need many distinct users. The password hash is a placeholder: these users cannot log in.
 */
export async function mintUsers(
  app: INestApplication,
  prisma: PrismaService,
  n: number,
  role: Role = Role.CUSTOMER,
): Promise<{ id: string; accessToken: string }[]> {
  const jwt = app.get(JwtService);
  const stamp = Date.now();
  const users = await prisma.user.createManyAndReturn({
    data: Array.from({ length: n }, (_, i) => ({
      email: `minted${i}-${stamp}-${++counter}@example.com`,
      name: `Minted ${i}`,
      role,
      passwordHash: 'not-a-real-hash',
    })),
    select: { id: true },
  });
  return Promise.all(
    users.map(async (u) => ({
      id: u.id,
      accessToken: await jwt.signAsync({ sub: u.id, role }),
    })),
  );
}
