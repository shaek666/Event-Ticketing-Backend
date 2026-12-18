import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiGoneResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Role } from '../generated/prisma/client.js';
import { BookingDetailView, BookingPage, BookingView, RefundQuoteView } from './booking.view.js';
import { BookingsService, PayResult } from './bookings.service.js';
import { CreateBookingDto } from './dto/create-booking.dto.js';
import { ListBookingsQuery } from './dto/list-bookings.query.dto.js';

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

  @Post(':id/pay')
  @HttpCode(200)
  @Roles(Role.CUSTOMER)
  @ApiOperation({
    summary: 'Pay for a PENDING hold (mock payment). Idempotent per user and Idempotency-Key',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      '8-128 characters: letters, digits, _ or -. Replaying a key returns the first result.',
  })
  @ApiOkResponse({
    description: 'Booking is PAID: { booking, payment: { id, amountCents, createdAt } }',
  })
  @ApiBadRequestResponse({ description: 'Missing or malformed Idempotency-Key, or invalid id' })
  @ApiNotFoundResponse({ description: 'Booking not found (or not yours)' })
  @ApiConflictResponse({
    description:
      'Booking already paid with another key, not payable, or key used for another booking',
  })
  @ApiGoneResponse({ description: 'Reservation expired' })
  @ApiUnprocessableEntityResponse({ description: 'Event is no longer available' })
  pay(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
  ): Promise<PayResult> {
    return this.bookings.pay(user, id, key);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Roles(Role.CUSTOMER)
  @ApiOperation({ summary: 'Cancel a PENDING hold; seats and promo use are given back' })
  @ApiOkResponse({ type: BookingView })
  @ApiNotFoundResponse({ description: 'Booking not found (or not yours)' })
  @ApiConflictResponse({ description: 'Only pending bookings can be cancelled' })
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<BookingView> {
    return this.bookings.cancel(user, id);
  }

  @Get('me')
  @Roles(Role.CUSTOMER)
  @ApiOperation({ summary: 'My bookings, newest first, with event and tier details' })
  @ApiOkResponse({ type: BookingPage })
  listMine(@CurrentUser() user: AuthUser, @Query() q: ListBookingsQuery): Promise<BookingPage> {
    return this.bookings.listMine(user, q);
  }

  @Get(':id/refund-quote')
  @Roles(Role.CUSTOMER)
  @ApiOperation({
    summary: 'What a refund would be right now: 100% over 7 days out, 50% down to 48 h, then 0',
  })
  @ApiOkResponse({ type: RefundQuoteView })
  @ApiNotFoundResponse({ description: 'Booking not found (or not yours)' })
  refundQuote(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<RefundQuoteView> {
    return this.bookings.refundQuote(user, id);
  }

  @Post(':id/refund')
  @HttpCode(200)
  @Roles(Role.CUSTOMER)
  @ApiOperation({ summary: 'Refund a PAID booking per the refund policy (seats go back on sale)' })
  @ApiOkResponse({ type: BookingView })
  @ApiNotFoundResponse({ description: 'Booking not found (or not yours)' })
  @ApiConflictResponse({ description: 'Booking is not refundable (not paid, or already refunded)' })
  @ApiUnprocessableEntityResponse({ description: 'Not refundable within 48 hours of the event' })
  refund(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<BookingView> {
    return this.bookings.refund(user, id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One booking: the owner or an ADMIN' })
  @ApiOkResponse({ type: BookingDetailView })
  @ApiNotFoundResponse({ description: 'Booking not found (or not yours)' })
  getOne(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<BookingDetailView> {
    return this.bookings.getOne(user, id);
  }
}
