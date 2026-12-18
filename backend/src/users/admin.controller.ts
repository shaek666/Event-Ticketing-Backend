import { Body, Controller, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Roles } from '../common/decorators/roles.decorator.js';
import { Role } from '../generated/prisma/client.js';
import { CreateOrganizerDto } from './dto/create-organizer.dto.js';
import { UsersService, type UserView } from './users.service.js';

@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin')
export class AdminController {
  constructor(private readonly users: UsersService) {}

  @Post('organizers')
  @Roles(Role.ADMIN)
  @ApiOperation({
    summary: 'Create an organizer account (admin only; organizers cannot self-register)',
  })
  @ApiCreatedResponse({ description: 'The new organizer (no password hash)' })
  @ApiConflictResponse({ description: 'Email already registered' })
  @ApiForbiddenResponse({ description: 'Caller is not an admin' })
  createOrganizer(@Body() dto: CreateOrganizerDto): Promise<UserView> {
    return this.users.createOrganizer(dto);
  }
}
