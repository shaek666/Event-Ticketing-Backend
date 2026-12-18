import { EventStatus } from '../../src/generated/prisma/client.js';
import type { PrismaService } from '../../src/prisma/prisma.service.js';

export interface TierSpec {
  name: string;
  priceCents: number;
  capacity: number;
  sold?: number;
  reserved?: number;
}

export const DEFAULT_TIERS: TierSpec[] = [
  { name: 'VIP', priceCents: 10000, capacity: 20 },
  { name: 'Regular', priceCents: 5000, capacity: 80 },
];

/** Inserts an event straight into the DB (no HTTP). Defaults: PUBLISHED, venue 100, starts in 30 days, VIP(20)/Regular(80). */
export async function createEvent(
  prisma: PrismaService,
  organizerId: string,
  opts: {
    status?: EventStatus;
    title?: string;
    venue?: string;
    venueCapacity?: number;
    startsAt?: Date;
    tiers?: TierSpec[];
  } = {},
) {
  return prisma.event.create({
    data: {
      organizerId,
      title: opts.title ?? 'Test Event',
      description: 'A test event',
      venue: opts.venue ?? 'Test Arena',
      venueCapacity: opts.venueCapacity ?? 100,
      startsAt: opts.startsAt ?? new Date(Date.now() + 30 * 86_400_000),
      status: opts.status ?? EventStatus.PUBLISHED,
      tiers: { create: opts.tiers ?? DEFAULT_TIERS },
    },
    include: { tiers: true },
  });
}

export const createPublishedEvent = (
  prisma: PrismaService,
  organizerId: string,
  opts: Omit<Parameters<typeof createEvent>[2], 'status'> = {},
) => createEvent(prisma, organizerId, { ...opts, status: EventStatus.PUBLISHED });
