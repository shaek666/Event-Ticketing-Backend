import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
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
import { CreatePromoDto } from './dto/create-promo.dto.js';
import { PromoCodesService } from './promo-codes.service.js';

@ApiTags('promo-codes')
@ApiBearerAuth()
@Roles(Role.ORGANIZER, Role.ADMIN)
@ApiForbiddenResponse({ description: 'Not the event owner / wrong role' })
@ApiNotFoundResponse({ description: 'Event not found' })
@Controller('events/:id/promo-codes')
export class PromoCodesController {
  constructor(private readonly promos: PromoCodesService) {}

  @Post()
  @ApiOperation({ summary: 'Create a promo code for an event (optionally for one tier)' })
  @ApiConflictResponse({ description: 'Code already exists for this event (case-insensitive)' })
  @ApiUnprocessableEntityResponse({ description: 'Tier not on this event, or event cancelled' })
  create(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreatePromoDto,
  ) {
    return this.promos.create(user, id, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List promo codes with usedCount, maxUses and remaining' })
  list(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.promos.list(user, id);
  }
}
