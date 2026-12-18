import { RegisterDto } from '../../auth/dto/register.dto.js';

/** Same fields and validation as self-signup; the role is fixed by the endpoint, never by input. */
export class CreateOrganizerDto extends RegisterDto {}
