import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';

export class OrganizerReportQuery {
  @ApiPropertyOptional({ format: 'uuid', description: 'ADMIN only: restrict to one organizer' })
  @IsOptional()
  @IsUUID()
  organizerId?: string;
}
