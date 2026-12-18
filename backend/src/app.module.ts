import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { LoggerModule } from 'nestjs-pino';
import { AuthModule } from './auth/auth.module.js';
import { BookingsModule } from './bookings/bookings.module.js';
import { UsersModule } from './users/users.module.js';
import { SecurityModule } from './common/security.module.js';
import { resolveRequestId } from './common/request-id.middleware.js';
import { ConfigModule } from './config/config.module.js';
import { ENV, type Env } from './config/env.js';
import { EventsModule } from './events/events.module.js';
import { ExpiryWorkerModule } from './expiry/expiry-worker.module.js';
import { HealthModule } from './health/health.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { ReportsModule } from './reports/reports.module.js';

@Module({
  imports: [
    ConfigModule,
    LoggerModule.forRootAsync({
      inject: [ENV],
      useFactory: (env: Env) => ({
        pinoHttp: {
          level: env.NODE_ENV === 'test' ? 'silent' : 'info',
          genReqId: (req) =>
            (req.id as string | undefined) ?? resolveRequestId(req.headers['x-request-id']),
          redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
          autoLogging: { ignore: (req) => req.url?.includes('/health/') ?? false },
        },
      }),
    }),
    ScheduleModule.forRoot(),
    BullModule.forRootAsync({
      inject: [ENV],
      // Producer connection: fail fast while Redis is down instead of hanging the booking request
      // (the sweeper covers a hold whose job was never enqueued). The worker has its own connection.
      useFactory: (env: Env) => ({
        connection: { url: env.REDIS_URL, enableOfflineQueue: false },
      }),
    }),
    PrismaModule,
    // Before AuthModule so the throttler guard runs before JwtAuthGuard.
    SecurityModule,
    AuthModule,
    EventsModule,
    BookingsModule,
    ReportsModule,
    UsersModule,
    ExpiryWorkerModule,
    HealthModule,
  ],
})
export class AppModule {}
