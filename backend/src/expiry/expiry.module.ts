import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { EXPIRY_QUEUE, ExpiryQueue } from './expiry.queue.js';

/** Producer side only (no Prisma or booking dependencies), so BookingsModule can import it. */
@Module({
  imports: [BullModule.registerQueue({ name: EXPIRY_QUEUE })],
  providers: [ExpiryQueue],
  exports: [ExpiryQueue],
})
export class ExpiryModule {}
