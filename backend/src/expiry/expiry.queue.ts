import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';

export const EXPIRY_QUEUE = 'booking-expiry';
export const EXPIRE_JOB = 'expire';

export interface ExpireJobData {
  bookingId: string;
}

/**
 * Schedules the release of an unpaid hold at its `expiresAt`, one delayed job per booking
 * (`jobId = bookingId`). Postgres stays the source of truth: a missed or failed job only delays
 * the release until the sweeper runs, so callers log a failure here and carry on.
 */
@Injectable()
export class ExpiryQueue {
  private readonly logger = new Logger(ExpiryQueue.name);

  constructor(@InjectQueue(EXPIRY_QUEUE) private readonly queue: Queue<ExpireJobData>) {
    // Without a listener, connection errors surface as unhandled 'error' events.
    this.queue.on('error', (err) => this.logger.error(`Expiry queue error: ${err.message}`));
  }

  async schedule(bookingId: string, at: Date): Promise<void> {
    await this.queue.add(
      EXPIRE_JOB,
      { bookingId },
      {
        jobId: bookingId,
        delay: Math.max(0, at.getTime() - Date.now()),
        removeOnComplete: true,
        removeOnFail: 100,
        attempts: 5,
        backoff: { type: 'exponential', delay: 1000 },
      },
    );
  }

  /** Removes the booking's job if it is still waiting; a missing job is not an error. */
  async cancel(bookingId: string): Promise<void> {
    await this.queue.remove(bookingId);
  }
}
