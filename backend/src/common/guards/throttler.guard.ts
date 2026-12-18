import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  ThrottlerGuard,
  type ThrottlerModuleOptions,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { AccessTokenPayload } from '../auth-user.js';

/**
 * Rate-limits per authenticated user when a VALID access token is presented, else per client IP.
 * The token is verified here (signature + expiry), never trusted unverified, so a forged `sub`
 * cannot be used to dodge or poison another user's bucket; invalid tokens fall back to the IP.
 */
@Injectable()
export class UserAwareThrottlerGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storageService: ThrottlerStorage,
    reflector: Reflector,
    private readonly jwt: JwtService,
  ) {
    super(options, storageService, reflector);
  }

  protected override async getTracker(req: Request): Promise<string> {
    const [scheme, token] = req.headers.authorization?.split(' ') ?? [];
    if (scheme === 'Bearer' && token) {
      try {
        const payload = await this.jwt.verifyAsync<AccessTokenPayload>(token);
        if (typeof payload.sub === 'string' && payload.sub) return `user:${payload.sub}`;
      } catch {
        // invalid or expired: treat as anonymous
      }
    }
    return `ip:${req.ip ?? 'unknown'}`;
  }
}
