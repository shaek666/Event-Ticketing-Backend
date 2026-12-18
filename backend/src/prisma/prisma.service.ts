import { Inject, Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { ENV, type Env } from '../config/env.js';
import { PrismaClient } from '../generated/prisma/client.js';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnApplicationShutdown {
  constructor(@Inject(ENV) env: Env) {
    super({
      adapter: new PrismaPg({ connectionString: env.DATABASE_URL, max: env.DB_POOL_MAX }),
      // Defaults for every interactive $transaction (booking, pay, refund, release, cancel): a burst
      // larger than the pool queues for a connection instead of failing fast with P2028.
      transactionOptions: { maxWait: env.DB_TX_MAX_WAIT_MS, timeout: env.DB_TX_TIMEOUT_MS },
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  /** After every onModuleDestroy hook, so the expiry worker finishes its jobs before this. */
  async onApplicationShutdown(): Promise<void> {
    await this.$disconnect();
  }
}
