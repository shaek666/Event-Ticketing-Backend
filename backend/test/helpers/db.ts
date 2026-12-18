import type { PrismaService } from '../../src/prisma/prisma.service.js';

/** Empties every application table between tests. Safe: e2e runs only against ticketing_test. */
export async function resetDb(prisma: Pick<PrismaService, '$executeRawUnsafe'>): Promise<void> {
  await prisma.$executeRawUnsafe(
    `TRUNCATE TABLE payments, bookings, promo_codes, ticket_tiers, events, refresh_tokens, users RESTART IDENTITY CASCADE`,
  );
}
