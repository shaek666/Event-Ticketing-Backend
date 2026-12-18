import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../common/auth-user.js';
import { ENV, type Env } from '../config/env.js';
import { platformFee } from '../domain/money.js';
import { EventsService } from '../events/events.service.js';
import { EventStatus, Prisma, Role } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { EventReport, EventSummary, EventTotals, TierReport } from './report.views.js';

interface Row {
  event_id: string;
  title: string;
  status: EventStatus;
  starts_at: Date;
  tier_id: string | null;
  tier_name: string | null;
  price_cents: number | null;
  capacity: number | null;
  tier_available: number | null;
  tickets_sold: bigint | null;
  active_holds: bigint | null;
  gross_cents: bigint | null;
  refunded_cents: bigint | null;
}

const emptyTotals = (): EventTotals => ({
  ticketsSold: 0,
  grossCents: 0,
  refundedCents: 0,
  platformFeeCents: 0,
  netCents: 0,
  capacity: 0,
  activeHolds: 0,
  available: 0,
});

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** One query: every tier of the matched events (LEFT JOIN keeps tiers/events without bookings). */
  private query(where: Prisma.Sql): Promise<Row[]> {
    return this.prisma.$queryRaw<Row[]>`
      SELECT e.id AS event_id, e.title, e.status, e.starts_at,
             t.id AS tier_id, t.name AS tier_name, t.price_cents, t.capacity,
             (t.capacity - t.sold - t.reserved) AS tier_available,
             COALESCE(SUM(b.quantity) FILTER (WHERE b.status = 'PAID'), 0)::bigint AS tickets_sold,
             COALESCE(SUM(b.quantity) FILTER (WHERE b.status = 'PENDING' AND b.expires_at > now()), 0)::bigint AS active_holds,
             COALESCE(SUM(b.total_cents) FILTER (WHERE b.status IN ('PAID', 'REFUNDED')), 0)::bigint AS gross_cents,
             COALESCE(SUM(b.refund_cents) FILTER (WHERE b.status = 'REFUNDED'), 0)::bigint AS refunded_cents
      FROM events e
      LEFT JOIN ticket_tiers t ON t.event_id = e.id
      LEFT JOIN bookings b ON b.tier_id = t.id
      WHERE ${where}
      GROUP BY e.id, t.id
      ORDER BY e.starts_at ASC, e.id ASC, t.price_cents DESC, t.name ASC`;
  }

  private tierReport(r: Row): TierReport {
    const gross = Number(r.gross_cents);
    const refunded = Number(r.refunded_cents);
    const { feeCents, netCents } = platformFee(gross - refunded, this.env.PLATFORM_FEE_BPS);
    return {
      tierId: r.tier_id!,
      name: r.tier_name!,
      priceCents: r.price_cents!,
      capacity: r.capacity!,
      ticketsSold: Number(r.tickets_sold),
      activeHolds: Number(r.active_holds),
      available: r.tier_available!,
      grossCents: gross,
      refundedCents: refunded,
      platformFeeCents: feeCents,
      netCents,
    };
  }

  private sum(tiers: TierReport[]): EventTotals {
    return tiers.reduce((t, x) => {
      t.ticketsSold += x.ticketsSold;
      t.grossCents += x.grossCents;
      t.refundedCents += x.refundedCents;
      t.platformFeeCents += x.platformFeeCents;
      t.netCents += x.netCents;
      t.capacity += x.capacity;
      t.activeHolds += x.activeHolds;
      t.available += x.available;
      return t;
    }, emptyTotals());
  }

  private group(rows: Row[]) {
    const events = new Map<string, { head: Row; tiers: TierReport[] }>();
    for (const r of rows) {
      let e = events.get(r.event_id);
      if (!e) events.set(r.event_id, (e = { head: r, tiers: [] }));
      if (r.tier_id) e.tiers.push(this.tierReport(r));
    }
    return [...events.values()];
  }

  async eventReport(user: AuthUser, eventId: string): Promise<EventReport> {
    const event = await this.events.getEventOrThrow(eventId);
    this.events.assertOwner(event, user);
    const [found] = this.group(await this.query(Prisma.sql`e.id = ${eventId}::uuid`));
    if (!found) throw new NotFoundException('Event not found');
    return {
      eventId,
      title: found.head.title,
      status: found.head.status,
      startsAt: found.head.starts_at,
      currency: this.env.CURRENCY,
      feeBps: this.env.PLATFORM_FEE_BPS,
      tiers: found.tiers,
      totals: this.sum(found.tiers),
    };
  }

  async summaries(user: AuthUser, organizerId?: string): Promise<EventSummary[]> {
    const owner = user.role === Role.ADMIN ? organizerId : user.id;
    const where = owner ? Prisma.sql`e.organizer_id = ${owner}::uuid` : Prisma.sql`TRUE`;
    return this.group(await this.query(where)).map(({ head, tiers }) => ({
      eventId: head.event_id,
      title: head.title,
      status: head.status,
      startsAt: head.starts_at,
      totals: this.sum(tiers),
    }));
  }
}
