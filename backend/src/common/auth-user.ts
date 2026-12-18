import type { Role } from '../generated/prisma/client.js';

/** The authenticated principal attached to `req.user` by JwtAuthGuard. */
export interface AuthUser {
  id: string;
  role: Role;
}

/** Claims of the access JWT. */
export interface AccessTokenPayload {
  sub: string;
  role: Role;
}
