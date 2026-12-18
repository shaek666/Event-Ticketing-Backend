import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { AuthUser } from '../common/auth-user.js';
import {
  EventStatus,
  Prisma,
  Role,
  type Event,
  type TicketTier,
} from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CreateEventDto } from './dto/create-event.dto.js';
import type { CreateTierDto, UpdateTierDto } from './dto/create-tier.dto.js';
import type { ListEventsQuery } from './dto/list-events.query.dto.js';
import type { UpdateEventDto } from './dto/update-event.dto.js';

export type TierView = Omit<TicketTier, 'eventId'> & { eventId: string; available: number };
/** Columns read under the row lock. */
type LockedEvent = Pick<Event, 'id' | 'organizerId' | 'venueCapacity' | 'status' | 'startsAt'>;
export type EventWithTiers = Event & { tiers: TicketTier[] };

const withAvailable = (t: TicketTier): TierView => ({
  ...t,
  available: t.capacity - t.sold - t.reserved,
});

const isUniqueViolation = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

@Injectable()
export class EventsService {
  constructor(private readonly prisma: PrismaService) {}

  /** 403 unless the user owns the event or is an ADMIN. Reused by promo, cancel and report tasks. */
  assertOwner(event: Pick<Event, 'organizerId'>, user: AuthUser): void {
    if (event.organizerId !== user.id && user.role !== Role.ADMIN) {
      throw new ForbiddenException('You do not own this event');
    }
  }

  /** Loads an event or throws 404. */
  async getEventOrThrow(id: string): Promise<Event> {
    const event = await this.prisma.event.findUnique({ where: { id } });
    if (!event) throw new NotFoundException('Event not found');
    return event;
  }

  async create(user: AuthUser, dto: CreateEventDto) {
    if (dto.startsAt.getTime() <= Date.now()) {
      throw new BadRequestException('startsAt must be in the future');
    }
    return this.prisma.event.create({
      data: {
        organizerId: user.id,
        title: dto.title,
        description: dto.description,
        venue: dto.venue,
        venueCapacity: dto.venueCapacity,
        startsAt: dto.startsAt,
      },
    });
  }

  async update(user: AuthUser, id: string, dto: UpdateEventDto) {
    return this.prisma.$transaction(async (tx) => {
      const event = await this.lockEvent(tx, id);
      this.assertOwner(event, user);
      if (event.status === EventStatus.CANCELLED) {
        throw new UnprocessableEntityException('Cancelled events cannot be edited');
      }
      const structural = dto.venueCapacity !== undefined || dto.startsAt !== undefined;
      if (structural && event.status !== EventStatus.DRAFT) {
        throw new UnprocessableEntityException(
          'venueCapacity and startsAt can only be changed while the event is DRAFT',
        );
      }
      if (dto.startsAt && dto.startsAt.getTime() <= Date.now()) {
        throw new BadRequestException('startsAt must be in the future');
      }
      if (dto.venueCapacity !== undefined) {
        const sum = await this.sumCapacities(tx, id);
        if (dto.venueCapacity < sum) {
          throw new UnprocessableEntityException(
            `venueCapacity cannot be below the sum of tier capacities (${sum})`,
          );
        }
      }
      return tx.event.update({ where: { id }, data: dto });
    });
  }

  async addTier(user: AuthUser, eventId: string, dto: CreateTierDto) {
    return this.prisma.$transaction(async (tx) => {
      const event = await this.lockEvent(tx, eventId);
      this.assertOwner(event, user);
      this.assertEditable(event);
      const sum = await this.sumCapacities(tx, eventId);
      if (sum + dto.capacity > event.venueCapacity) {
        throw new UnprocessableEntityException(
          `Tier capacities (${sum + dto.capacity}) would exceed venue capacity (${event.venueCapacity})`,
        );
      }
      try {
        return withAvailable(await tx.ticketTier.create({ data: { eventId, ...dto } }));
      } catch (e) {
        if (isUniqueViolation(e)) throw new ConflictException('Tier name already exists');
        throw e;
      }
    });
  }

  async updateTier(user: AuthUser, eventId: string, tierId: string, dto: UpdateTierDto) {
    return this.prisma.$transaction(async (tx) => {
      const event = await this.lockEvent(tx, eventId);
      this.assertOwner(event, user);
      this.assertEditable(event);
      const tier = await tx.ticketTier.findFirst({ where: { id: tierId, eventId } });
      if (!tier) throw new NotFoundException('Tier not found');

      if (dto.capacity !== undefined) {
        if (dto.capacity > tier.capacity) {
          const sum = await this.sumCapacities(tx, eventId);
          if (sum - tier.capacity + dto.capacity > event.venueCapacity) {
            throw new UnprocessableEntityException(
              `Tier capacities would exceed venue capacity (${event.venueCapacity})`,
            );
          }
        }
        // Conditional update: stays correct even if a booking lands between read and write.
        const updated = await tx.$executeRaw`
          UPDATE ticket_tiers SET capacity = ${dto.capacity}
          WHERE id = ${tierId}::uuid AND sold + reserved <= ${dto.capacity}`;
        if (updated === 0) {
          throw new UnprocessableEntityException(
            'Capacity cannot be below sold + reserved tickets',
          );
        }
      }
      try {
        const data: Prisma.TicketTierUpdateInput = {};
        if (dto.name !== undefined) data.name = dto.name;
        if (dto.priceCents !== undefined) data.priceCents = dto.priceCents;
        return withAvailable(await tx.ticketTier.update({ where: { id: tierId }, data }));
      } catch (e) {
        if (isUniqueViolation(e)) throw new ConflictException('Tier name already exists');
        throw e;
      }
    });
  }

  async publish(user: AuthUser, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const event = await this.lockEvent(tx, id);
      this.assertOwner(event, user);
      if (event.status !== EventStatus.DRAFT) {
        throw new ConflictException(`Event is already ${event.status}`);
      }
      if ((await tx.ticketTier.count({ where: { eventId: id } })) < 1) {
        throw new UnprocessableEntityException('Add at least one ticket tier before publishing');
      }
      if (event.startsAt.getTime() <= Date.now()) {
        throw new UnprocessableEntityException('Event start must be in the future to publish');
      }
      return tx.event.update({ where: { id }, data: { status: EventStatus.PUBLISHED } });
    });
  }

  async listPublic(q: ListEventsQuery) {
    const now = new Date();
    const startsAt: Prisma.DateTimeFilter = { gt: now };
    if (q.from && q.from > now) startsAt.gte = q.from;
    if (q.to) startsAt.lte = q.to;
    const where: Prisma.EventWhereInput = { status: EventStatus.PUBLISHED, startsAt };
    const term = q.q?.trim();
    if (term) {
      where.OR = [
        { title: { contains: term, mode: 'insensitive' } },
        { venue: { contains: term, mode: 'insensitive' } },
      ];
    }
    const [total, rows] = await Promise.all([
      this.prisma.event.count({ where }),
      this.prisma.event.findMany({
        where,
        include: { tiers: true },
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        skip: (q.page - 1) * q.limit,
        take: q.limit,
      }),
    ]);
    return { items: rows.map((e) => this.summarize(e)), page: q.page, limit: q.limit, total };
  }

  async listOwn(user: AuthUser) {
    const rows = await this.prisma.event.findMany({
      where: { organizerId: user.id },
      include: { tiers: true },
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((e) => this.summarize(e));
  }

  /** Owner/admin see any status; everyone else only PUBLISHED. Hidden events are 404, not 403. */
  async getVisible(id: string, user?: AuthUser) {
    const event = await this.prisma.event.findUnique({
      where: { id },
      include: { tiers: { orderBy: [{ priceCents: 'desc' }, { name: 'asc' }] } },
    });
    const canSee =
      event &&
      (event.status === EventStatus.PUBLISHED ||
        (user && (event.organizerId === user.id || user.role === Role.ADMIN)));
    if (!event || !canSee) throw new NotFoundException('Event not found');
    return { ...event, tiers: event.tiers.map(withAvailable) };
  }

  private summarize(e: EventWithTiers) {
    const { tiers, ...event } = e;
    return {
      ...event,
      minPriceCents: tiers.length ? Math.min(...tiers.map((t) => t.priceCents)) : null,
      available: tiers.reduce((n, t) => n + (t.capacity - t.sold - t.reserved), 0),
    };
  }

  private assertEditable(event: Pick<Event, 'status'>) {
    if (event.status === EventStatus.CANCELLED) {
      throw new UnprocessableEntityException('Cancelled events cannot be edited');
    }
  }

  /** `SELECT ... FOR UPDATE` on the event row: serializes tier/capacity changes per event. */
  private async lockEvent(tx: Prisma.TransactionClient, id: string): Promise<LockedEvent> {
    const rows = await tx.$queryRaw<
      {
        id: string;
        organizer_id: string;
        venue_capacity: number;
        status: EventStatus;
        starts_at: Date;
      }[]
    >`SELECT id, organizer_id, venue_capacity, status, starts_at FROM events WHERE id = ${id}::uuid FOR UPDATE`;
    const r = rows[0];
    if (!r) throw new NotFoundException('Event not found');
    return {
      id: r.id,
      organizerId: r.organizer_id,
      venueCapacity: r.venue_capacity,
      status: r.status,
      startsAt: r.starts_at,
    };
  }

  private async sumCapacities(tx: Prisma.TransactionClient, eventId: string): Promise<number> {
    const agg = await tx.ticketTier.aggregate({ where: { eventId }, _sum: { capacity: true } });
    return agg._sum.capacity ?? 0;
  }
}
