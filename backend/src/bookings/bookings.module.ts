import { Module } from '@nestjs/common';
import { EventsModule } from '../events/events.module.js';
import { ExpiryModule } from '../expiry/expiry.module.js';
import { BookingReleaseService } from './booking-release.service.js';
import { BookingsController } from './bookings.controller.js';
import { BookingsService } from './bookings.service.js';
import { EventCancellationController } from './event-cancellation.controller.js';
import { EventCancellationService } from './event-cancellation.service.js';
import { InventoryRepository } from './inventory.repository.js';

@Module({
  imports: [EventsModule, ExpiryModule],
  controllers: [BookingsController, EventCancellationController],
  providers: [
    BookingsService,
    InventoryRepository,
    BookingReleaseService,
    EventCancellationService,
  ],
  exports: [BookingsService, InventoryRepository, BookingReleaseService],
})
export class BookingsModule {}
