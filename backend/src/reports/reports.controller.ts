import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Role } from '../generated/prisma/client.js';
import { OrganizerReportQuery } from './dto/organizer-report.query.dto.js';
import { EventReport, EventSummary } from './report.views.js';
import { ReportsService } from './reports.service.js';

@ApiTags('reports')
@ApiBearerAuth()
@Roles(Role.ORGANIZER, Role.ADMIN)
@ApiForbiddenResponse({ description: 'Not the event owner / wrong role' })
@Controller('organizer')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('events/:id/report')
  @ApiOperation({
    summary: 'Sales and earnings for one event, per tier',
    description:
      'Gross is PAID + REFUNDED totals, net paid is gross minus refunds, and the platform fee ' +
      'is taken on the net paid amount. Refunded tickets do not count as sold.',
  })
  @ApiOkResponse({ type: EventReport })
  @ApiNotFoundResponse({ description: 'Event not found' })
  eventReport(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.reports.eventReport(user, id);
  }

  @Get('report')
  @ApiOperation({
    summary: "Per-event earnings summary for the caller's events",
    description: 'ADMIN sees every event and may filter with organizerId. Sorted by startsAt.',
  })
  @ApiOkResponse({ type: [EventSummary] })
  summaries(@CurrentUser() user: AuthUser, @Query() query: OrganizerReportQuery) {
    return this.reports.summaries(user, query.organizerId);
  }
}
