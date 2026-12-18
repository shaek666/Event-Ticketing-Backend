import { Injectable } from '@nestjs/common';

/**
 * Schedules the release of an unpaid hold at its `expiresAt`. Postgres stays the source of truth:
 * a missed or failed job only delays the release until the sweeper runs.
 * Placeholder until the BullMQ implementation lands: both methods are no-ops.
 */
@Injectable()
export class ExpiryQueue {
  async schedule(_bookingId: string, _at: Date): Promise<void> {}

  async cancel(_bookingId: string): Promise<void> {}
}
