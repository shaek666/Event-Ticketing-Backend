import { Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Role } from '../generated/prisma/client.js';

/** Placeholder so role guards can be exercised end to end; Task 7 replaces it. */
@ApiTags('events')
@Controller('events')
export class EventsController {
  @Post()
  @Roles(Role.ORGANIZER, Role.ADMIN)
  @HttpCode(HttpStatus.NOT_IMPLEMENTED)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create an event (not implemented yet)' })
  create() {
    return { message: 'Not implemented' };
  }
}
