import '../src/config/dotenv.js';
import { PrismaPg } from '@prisma/adapter-pg';
import argon2 from 'argon2';
import { pathToFileURL } from 'node:url';
import { DiscountType, EventStatus, PrismaClient, Role } from '../src/generated/prisma/client.js';

/**
 * Idempotent demo data: users are upserted by email, events are identified by (organizer, title)
 * and promo codes by (event, code). Existing rows are left untouched, so re-running never
 * duplicates anything and never resets passwords or tier counters. No bookings are seeded
 * (tier counters therefore stay consistent by construction).
 */

export const DEMO_PASSWORD = 'Password123!';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const USERS: { email: string; name: string; role: Role }[] = [
  { email: 'admin@demo.test', name: 'Demo Admin', role: Role.ADMIN },
  { email: 'org1@demo.test', name: 'Aurora Events', role: Role.ORGANIZER },
  { email: 'org2@demo.test', name: 'Lakeside Live', role: Role.ORGANIZER },
  { email: 'alice@demo.test', name: 'Alice Rahman', role: Role.CUSTOMER },
  { email: 'bob@demo.test', name: 'Bob Chowdhury', role: Role.CUSTOMER },
  { email: 'carol@demo.test', name: 'Carol Islam', role: Role.CUSTOMER },
  { email: 'dave@demo.test', name: 'Dave Karim', role: Role.CUSTOMER },
  { email: 'erin@demo.test', name: 'Erin Ahmed', role: Role.CUSTOMER },
];

interface DemoEvent {
  organizer: string;
  title: string;
  description: string;
  venue: string;
  venueCapacity: number;
  startsInMs: number;
  tiers: { name: string; priceCents: number; capacity: number }[];
  promos?: {
    code: string;
    discountType: DiscountType;
    discountValue: number;
    maxUses: number;
    tier?: string;
  }[];
}

const EVENTS: DemoEvent[] = [
  {
    organizer: 'org1@demo.test',
    title: 'Winter Concert',
    description: 'An evening of live orchestral and contemporary music under the lights.',
    venue: 'Grand Hall, Dhaka',
    venueCapacity: 100,
    startsInMs: 30 * DAY_MS,
    tiers: [
      { name: 'VIP', priceCents: 500_000, capacity: 20 },
      { name: 'Regular', priceCents: 150_000, capacity: 80 },
    ],
    promos: [
      { code: 'SAVE20', discountType: DiscountType.PERCENT, discountValue: 20, maxUses: 50 },
      {
        code: 'VIP500',
        discountType: DiscountType.FIXED,
        discountValue: 50_000,
        maxUses: 5,
        tier: 'VIP',
      },
    ],
  },
  {
    organizer: 'org2@demo.test',
    title: 'Tech Meetup',
    description: 'Talks and lightning demos on backend engineering, followed by networking.',
    venue: 'Innovation Hub, Gulshan',
    venueCapacity: 120,
    startsInMs: 5 * DAY_MS,
    tiers: [
      { name: 'VIP', priceCents: 80_000, capacity: 20 },
      { name: 'Regular', priceCents: 25_000, capacity: 100 },
    ],
  },
  {
    organizer: 'org2@demo.test',
    title: 'Comedy Night',
    description: 'Stand-up from five local comedians. Starts in under two days, so no refunds.',
    venue: 'The Laugh Loft, Banani',
    venueCapacity: 60,
    startsInMs: 36 * HOUR_MS,
    tiers: [
      { name: 'VIP', priceCents: 200_000, capacity: 10 },
      { name: 'Regular', priceCents: 80_000, capacity: 50 },
    ],
  },
  {
    organizer: 'org1@demo.test',
    title: 'Flash Sale Demo',
    description: 'Ten seats only: try booking this one concurrently to see sold-out handling.',
    venue: 'Studio 10, Dhanmondi',
    venueCapacity: 10,
    startsInMs: 14 * DAY_MS,
    tiers: [{ name: 'Regular', priceCents: 100_000, capacity: 10 }],
  },
];

export interface SeedResult {
  users: number;
  events: number;
  eventsCreated: number;
}

export async function seed(prisma: PrismaClient, now = new Date()): Promise<SeedResult> {
  if (process.env.NODE_ENV === 'production' && process.env.SEED_ALLOW_PRODUCTION !== 'true') {
    throw new Error(
      'Refusing to seed demo accounts with well-known passwords in production (set SEED_ALLOW_PRODUCTION=true to override)',
    );
  }

  const ids = new Map<string, string>();
  for (const u of USERS) {
    const existing = await prisma.user.findUnique({ where: { email: u.email } });
    const user =
      existing ??
      (await prisma.user.upsert({
        where: { email: u.email },
        update: {},
        create: {
          ...u,
          passwordHash: await argon2.hash(DEMO_PASSWORD, { type: argon2.argon2id }),
        },
      }));
    ids.set(u.email, user.id);
  }

  let eventsCreated = 0;
  // Events have no natural unique key, so serialise concurrent seed runs with an advisory lock.
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('seed-demo-data'))`;
    for (const e of EVENTS) {
      const organizerId = ids.get(e.organizer)!;
      let event = await tx.event.findFirst({
        where: { organizerId, title: e.title },
        include: { tiers: true },
      });
      if (!event) {
        event = await tx.event.create({
          data: {
            organizerId,
            title: e.title,
            description: e.description,
            venue: e.venue,
            venueCapacity: e.venueCapacity,
            startsAt: new Date(now.getTime() + e.startsInMs),
            status: EventStatus.PUBLISHED,
            tiers: { create: e.tiers },
          },
          include: { tiers: true },
        });
        eventsCreated += 1;
      }
      for (const p of e.promos ?? []) {
        await tx.promoCode.upsert({
          where: { eventId_code: { eventId: event.id, code: p.code } },
          update: {},
          create: {
            eventId: event.id,
            code: p.code,
            discountType: p.discountType,
            discountValue: p.discountValue,
            maxUses: p.maxUses,
            tierId: p.tier ? event.tiers.find((t) => t.name === p.tier)!.id : null,
          },
        });
      }
    }
  });

  return { users: USERS.length, events: EVENTS.length, eventsCreated };
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    const result = await seed(prisma);
    console.log(
      `Seed complete: ${result.users} users, ${result.events} events (${result.eventsCreated} newly created).`,
    );
    console.log(
      `Demo accounts (password ${DEMO_PASSWORD}): ${USERS.map((u) => u.email).join(', ')}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

// Run only when executed directly (tsx prisma/seed.ts), not when imported by tests.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
