import { describe, expect, it } from '@jest/globals';
import { ServiceUnavailableException } from '@nestjs/common';
import type { Env } from '../config/env.js';
import type { PromoCodesService } from '../events/promo-codes.service.js';
import type { ExpiryQueue } from '../expiry/expiry.queue.js';
import { Role } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { BookingReleaseService } from './booking-release.service.js';
import { BookingsService } from './bookings.service.js';
import type { InventoryRepository } from './inventory.repository.js';

const deadlock = Object.assign(new Error('deadlock'), {
  code: 'P2034',
  meta: { driverAdapterError: { cause: { kind: 'TransactionWriteConflict' } } },
});
const txTimeout = Object.assign(new Error('tx timeout'), { code: 'P2028' });

const booking = {
  id: 'b1',
  status: 'PENDING',
  eventId: 'e1',
  tierId: 't1',
  quantity: 1,
  unitPriceCents: 100,
  discountCents: 0,
  totalCents: 100,
  expiresAt: new Date(),
  promoCode: null,
};

/** BookingsService whose booking transaction fails with `failures` in order, then succeeds. */
function serviceFailingWith(failures: Error[]) {
  let calls = 0;
  const prisma = {
    ticketTier: { findUnique: async () => ({ eventId: 'e1' }) },
    booking: { findFirst: async () => null },
    $transaction: async () => {
      const failure = failures[calls++];
      if (failure) throw failure;
      return booking;
    },
  } as unknown as PrismaService;
  const expiry = { schedule: async () => undefined } as unknown as ExpiryQueue;
  const service = new BookingsService(
    prisma,
    {} as InventoryRepository,
    {} as PromoCodesService,
    expiry,
    {} as BookingReleaseService,
    { HOLD_TTL_MINUTES: 10, NODE_ENV: 'test' } as Env,
  );
  const create = () =>
    service.create({ id: 'u1', role: Role.CUSTOMER }, { tierId: 't1', quantity: 1 });
  return { create, calls: () => calls };
}

describe('BookingsService.create transaction retry', () => {
  it('retries a deadlocked transaction and succeeds', async () => {
    const s = serviceFailingWith([deadlock, deadlock]);
    await expect(s.create()).resolves.toMatchObject({ id: 'b1' });
    expect(s.calls()).toBe(3);
  });

  it('gives up with 503 after two retries', async () => {
    const s = serviceFailingWith([deadlock, deadlock, deadlock, deadlock]);
    await expect(s.create()).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(s.calls()).toBe(3);
  });

  it('maps a transaction timeout (P2028) to 503 without retrying', async () => {
    const s = serviceFailingWith([txTimeout]);
    await expect(s.create()).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(s.calls()).toBe(1);
  });

  it('passes other errors through untouched', async () => {
    const boom = new Error('boom');
    const s = serviceFailingWith([boom]);
    await expect(s.create()).rejects.toBe(boom);
    expect(s.calls()).toBe(1);
  });
});
