import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { AuthUser } from '../common/auth-user.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Role } from '../generated/prisma/client.js';
import { CreateEventDto } from './dto/create-event.dto.js';
import { CreateTierDto, UpdateTierDto } from './dto/create-tier.dto.js';
import { ListEventsQuery } from './dto/list-events.query.dto.js';
import { UpdateEventDto } from './dto/update-event.dto.js';
import { EventsService } from './events.service.js';

const forbidden = () => ApiForbiddenResponse({ description: 'Not the event owner / wrong role' });
const notFound = () => ApiNotFoundResponse({ description: 'Event (or tier) not found' });
const unprocessable = () =>
  ApiUnprocessableEntityResponse({ description: 'Business rule violated (capacity, status, ...)' });

@ApiTags('events')
@Controller()
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Post('events')
  @Roles(Role.ORGANIZER, Role.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a DRAFT event' })
  @forbidden()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateEventDto) {
    return this.events.create(user, dto);
  }

  @Get('events')
  @Public()
  @ApiOperation({ summary: 'List upcoming published events (paginated)' })
  list(@Query() query: ListEventsQuery) {
    return this.events.listPublic(query);
  }

  @Get('organizer/events')
  @Roles(Role.ORGANIZER, Role.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: "List the caller's own events (all statuses)" })
  @forbidden()
  listOwn(@CurrentUser() user: AuthUser) {
    return this.events.listOwn(user);
  }

  @Get('events/:id')
  @Public()
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Event detail with tiers and availability',
    description:
      'Public for PUBLISHED events. A bearer token for the owner/admin also exposes DRAFT/CANCELLED.',
  })
  @notFound()
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user?: AuthUser) {
    return this.events.getVisible(id, user);
  }

  @Patch('events/:id')
  @Roles(Role.ORGANIZER, Role.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Edit an event (venueCapacity/startsAt only while DRAFT)' })
  @forbidden()
  @notFound()
  @unprocessable()
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateEventDto,
  ) {
    return this.events.update(user, id, dto);
  }

  @Post('events/:id/tiers')
  @Roles(Role.ORGANIZER, Role.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Add a ticket tier (sum of capacities <= venue capacity)' })
  @forbidden()
  @notFound()
  @ApiConflictResponse({ description: 'Tier name already exists on this event' })
  @unprocessable()
  addTier(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateTierDto,
  ) {
    return this.events.addTier(user, id, dto);
  }

  @Patch('events/:id/tiers/:tierId')
  @Roles(Role.ORGANIZER, Role.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Edit a tier (capacity cannot go below sold + reserved)' })
  @forbidden()
  @notFound()
  @ApiConflictResponse({ description: 'Tier name already exists on this event' })
  @unprocessable()
  updateTier(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tierId', ParseUUIDPipe) tierId: string,
    @Body() dto: UpdateTierDto,
  ) {
    return this.events.updateTier(user, id, tierId, dto);
  }

  @Post('events/:id/publish')
  @Roles(Role.ORGANIZER, Role.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Publish a DRAFT event (needs >= 1 tier and a future start)' })
  @forbidden()
  @notFound()
  @ApiConflictResponse({ description: 'Event is not a DRAFT' })
  @unprocessable()
  publish(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.events.publish(user, id);
  }
}
