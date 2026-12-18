import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Worker, type Job } from 'bullmq';
import { BookingReleaseService } from '../bookings/booking-release.service.js';
import { ENV, type Env } from '../config/env.js';
import { EXPIRY_QUEUE, type ExpireJobData } from './expiry.queue.js';

/**
 * Consumes `booking-expiry` jobs. The Worker is built here rather than with @Processor so that it
 * gets its own Redis connection (`maxRetriesPerRequest: null`, waits through outages) while the
 * producer Queue fails fast, and so it can be switched off with EXPIRY_WORKER_ENABLED=false
 * (e2e tests, or an API-only instance).
 */
@Injectable()
export class ExpiryProcessor implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ExpiryProcessor.name);
  private worker?: Worker<ExpireJobData>;

  constructor(
    private readonly releases: BookingReleaseService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.env.EXPIRY_WORKER_ENABLED) return;
    this.worker = new Worker<ExpireJobData>(EXPIRY_QUEUE, (job) => this.process(job), {
      connection: { url: this.env.REDIS_URL, maxRetriesPerRequest: null },
      concurrency: 5,
    });
    this.worker.on('failed', (job, err) => {
      this.logger.warn(
        `Expiry job ${job?.id} failed (attempt ${job?.attemptsMade}): ${err.message}`,
      );
    });
    this.worker.on('error', (err) => this.logger.error(`Expiry worker error: ${err.message}`));
  }

  /** Lets in-flight jobs finish before Prisma disconnects. */
  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }

  async process(job: Job<ExpireJobData>): Promise<boolean> {
    return this.releases.release(job.data.bookingId, 'EXPIRED', { requireExpired: true });
  }
}
