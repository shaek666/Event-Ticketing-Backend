import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { BookingReleaseService } from '../bookings/booking-release.service.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** Most holds one run releases; the next run (a minute later) picks up the rest. */
const SWEEP_MAX = 200;

/**
 * Safety net for the delayed jobs: releases PENDING holds past `expires_at` that no job released
 * (Redis lost the job, the worker was down, enqueue failed). Each hold is locked FOR UPDATE SKIP
 * LOCKED and released in its own short transaction, so concurrent sweepers on several instances
 * split the work instead of waiting on each other, a hold is never released twice, and a sweep
 * holds at most one booking's promo and tier rows at a time.
 */
@Injectable()
export class SweeperService {
  private readonly logger = new Logger(SweeperService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly releases: BookingReleaseService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async scheduledSweep(): Promise<void> {
    if (!this.env.SWEEPER_ENABLED) return;
    try {
      const released = await this.sweep();
      if (released > 0) this.logger.log(`Released ${released} expired hold(s)`);
    } catch (err) {
      this.logger.error(`Expiry sweep failed: ${(err as Error).message}`, (err as Error).stack);
    }
  }

  /** Releases up to SWEEP_MAX expired holds; returns how many this call released. */
  async sweep(): Promise<number> {
    // Holds whose release failed in this run: skipped so a broken one cannot stall the loop.
    const skipIds: string[] = [];
    let released = 0;
    for (let i = 0; i < SWEEP_MAX; i++) {
      let id: string | undefined;
      try {
        const outcome = await this.prisma.$transaction(async (tx) => {
          const rows = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM bookings
            WHERE status = 'PENDING'::booking_status AND expires_at <= now()
              AND id <> ALL(${skipIds}::uuid[])
            ORDER BY expires_at
            LIMIT 1
            FOR UPDATE SKIP LOCKED`;
          id = rows[0]?.id;
          if (!id) return 'done' as const;
          const ok = await this.releases.releaseInTx(tx, id, 'EXPIRED', { requireExpired: true });
          return ok ? ('released' as const) : ('skipped' as const);
        });
        if (outcome === 'done') break;
        if (outcome === 'released') released += 1;
        else skipIds.push(id!);
      } catch (err) {
        if (!id) throw err;
        this.logger.error(`Could not release booking ${id}: ${(err as Error).message}`);
        skipIds.push(id);
      }
    }
    return released;
  }
}
