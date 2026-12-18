import { Module } from '@nestjs/common';
import { EventsController } from './events.controller.js';
import { EventsService } from './events.service.js';
import { PromoCodesController } from './promo-codes.controller.js';
import { PromoCodesService } from './promo-codes.service.js';

@Module({
  controllers: [EventsController, PromoCodesController],
  providers: [EventsService, PromoCodesService],
  exports: [EventsService, PromoCodesService],
})
export class EventsModule {}
