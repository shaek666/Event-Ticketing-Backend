import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { Role } from '../../generated/prisma/client.js';
import type { AccessTokenPayload, AuthUser } from '../auth-user.js';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';

const ROLES = new Set<string>(Object.values(Role));

/**
 * Global guard: every route needs a valid access token unless marked @Public().
 * On @Public routes a valid bearer token still populates `req.user` (optional auth).
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const req = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const [scheme, token] = req.headers.authorization?.split(' ') ?? [];
    if (scheme !== 'Bearer' || !token) {
      if (isPublic) return true;
      throw new UnauthorizedException('Missing bearer token');
    }

    try {
      const payload = await this.jwt.verifyAsync<AccessTokenPayload>(token);
      if (typeof payload.sub !== 'string' || !ROLES.has(payload.role))
        throw new Error('bad claims');
      req.user = { id: payload.sub, role: payload.role };
    } catch {
      // Public routes treat a bad token as anonymous (optional auth); protected routes reject it.
      if (isPublic) return true;
      throw new UnauthorizedException('Invalid or expired token');
    }
    return true;
  }
}
