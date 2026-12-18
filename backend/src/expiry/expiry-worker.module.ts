import { Module } from '@nestjs/common';
import { BookingsModule } from '../bookings/bookings.module.js';
import { ExpiryProcessor } from './expiry.processor.js';
import { SweeperService } from './sweeper.service.js';

/** Consumer side: the BullMQ worker and the every-minute sweeper. */
@Module({
  imports: [BookingsModule],
  providers: [ExpiryProcessor, SweeperService],
})
export class ExpiryWorkerModule {}
