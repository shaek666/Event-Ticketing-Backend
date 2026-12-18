import { Body, Controller, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Role } from '../generated/prisma/client.js';
import { BookingView } from './booking.view.js';
import { BookingsService } from './bookings.service.js';
import { CreateBookingDto } from './dto/create-booking.dto.js';

@ApiTags('bookings')
@ApiBearerAuth()
@Controller('bookings')
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}

  @Post()
  @Roles(Role.CUSTOMER)
  @ApiOperation({
    summary: 'Hold seats on one tier (PENDING until paid or HOLD_TTL_MINUTES pass)',
  })
  @ApiCreatedResponse({ type: BookingView })
  @ApiForbiddenResponse({ description: 'Only customers can book' })
  @ApiNotFoundResponse({ description: 'Ticket tier not found' })
  @ApiConflictResponse({
    description:
      'Not enough tickets available / promo code usage limit reached / already a pending booking for this event',
  })
  @ApiUnprocessableEntityResponse({
    description: 'Event not published or already started, or invalid promo code',
  })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateBookingDto): Promise<BookingView> {
    return this.bookings.create(user, dto);
  }
}
