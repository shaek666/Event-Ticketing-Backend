import { Controller, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Role } from '../generated/prisma/client.js';
import { EventCancellationService, EventCancellationView } from './event-cancellation.service.js';

/**
 * Lives in BookingsModule, not EventsModule: it needs the booking services, and BookingsModule
 * already imports EventsModule, so the reverse import would be a cycle.
 */
@ApiTags('events')
@Controller()
export class EventCancellationController {
  constructor(private readonly cancellation: EventCancellationService) {}

  @Post('events/:id/cancel')
  @Roles(Role.ORGANIZER, Role.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Cancel an event',
    description:
      'Every PAID booking is refunded 100% whatever the refund window, PENDING holds are ' +
      'cancelled (seats and promo use returned), and new bookings and payments are refused.',
  })
  @ApiOkResponse({ type: EventCancellationView })
  @ApiForbiddenResponse({ description: 'Not the event owner / wrong role' })
  @ApiNotFoundResponse({ description: 'Event not found' })
  @ApiConflictResponse({ description: 'Event is already cancelled' })
  @ApiServiceUnavailableResponse({ description: 'Lock contention, retry' })
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<EventCancellationView> {
    return this.cancellation.cancel(user, id);
  }
}
