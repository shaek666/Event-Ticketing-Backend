import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { BookingReleaseService } from '../bookings/booking-release.service.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';

const BATCH_SIZE = 200;

/**
 * Safety net for the delayed jobs: releases PENDING holds past `expires_at` that no job released
 * (Redis lost the job, the worker was down, enqueue failed). Rows are locked FOR UPDATE SKIP LOCKED
 * and released in the same transaction, so concurrent sweepers on several instances split the work
 * instead of waiting on each other, and a hold is never released twice.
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

  /** Releases up to one batch of expired holds; returns how many this call released. */
  async sweep(): Promise<number> {
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM bookings
          WHERE status = 'PENDING'::booking_status AND expires_at <= now()
          ORDER BY expires_at
          LIMIT ${BATCH_SIZE}
          FOR UPDATE SKIP LOCKED`;

        let released = 0;
        for (const { id } of rows) {
          // A savepoint per booking: one hold with broken counters is logged and skipped
          // instead of rolling back (and blocking) the whole batch on every run.
          await tx.$executeRaw`SAVEPOINT release_one`;
          try {
            if (await this.releases.releaseInTx(tx, id, 'EXPIRED', { requireExpired: true })) {
              released += 1;
            }
            await tx.$executeRaw`RELEASE SAVEPOINT release_one`;
          } catch (err) {
            await tx.$executeRaw`ROLLBACK TO SAVEPOINT release_one`;
            this.logger.error(`Could not release booking ${id}: ${(err as Error).message}`);
          }
        }
        return released;
      },
      { timeout: 30_000 },
    );
  }
}
