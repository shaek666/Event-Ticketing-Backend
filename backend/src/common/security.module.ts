import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { ENV, type Env } from '../config/env.js';
import { UserAwareThrottlerGuard } from './guards/throttler.guard.js';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';

/** Metadata key @Throttle({ auth: ... }) writes on a handler (THROTTLER:LIMIT + throttler name). */
const AUTH_LIMIT_METADATA = 'THROTTLER:LIMITauth';

export const AUTH_THROTTLE = { limit: 10, ttl: 60_000 } as const;

@Module({
  providers: [RedisThrottlerStorage],
  exports: [RedisThrottlerStorage],
})
class ThrottlerStorageModule {}

@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      imports: [ThrottlerStorageModule],
      inject: [ENV, RedisThrottlerStorage],
      useFactory: (env: Env, storage: RedisThrottlerStorage) => ({
        storage,
        throttlers: [
          { name: 'default', limit: env.THROTTLE_LIMIT, ttl: env.THROTTLE_TTL_MS },
          {
            // All named throttlers apply to every route in v6; `auth` only applies to handlers
            // that opt in with @Throttle({ auth: ... }).
            name: 'auth',
            ...AUTH_THROTTLE,
            skipIf: (context) => !Reflect.getMetadata(AUTH_LIMIT_METADATA, context.getHandler()),
          },
        ],
      }),
    }),
  ],
  providers: [
    // Registered before AuthModule's guards (see AppModule import order): abusive requests are
    // rejected before any JWT verification/argon2 work. The guard verifies the token itself, so
    // correctness does not depend on running before or after JwtAuthGuard.
    { provide: APP_GUARD, useClass: UserAwareThrottlerGuard },
  ],
})
export class SecurityModule {}
