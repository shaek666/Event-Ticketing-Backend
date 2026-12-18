import { PartialType } from '@nestjs/swagger';
import { CreateEventDto } from './create-event.dto.js';

/** All fields optional. venueCapacity and startsAt are only editable while the event is DRAFT. */
export class UpdateEventDto extends PartialType(CreateEventDto) {}
