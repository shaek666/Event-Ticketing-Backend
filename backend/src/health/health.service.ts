import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';
import pg from 'pg';
import { ENV, type Env } from '../config/env.js';

const CHECK_TIMEOUT_MS = 2000;

type Probe = 'up' | 'down';

/**
 * Readiness probes. The pg pool is a stand-in until PrismaService exists (Task 2 replaces it).
 */
@Injectable()
export class HealthService implements OnModuleDestroy {
  private readonly pool: pg.Pool;
  private readonly redis: Redis;

  constructor(@Inject(ENV) env: Env) {
    this.pool = new pg.Pool({
      connectionString: env.DATABASE_URL,
      max: 1,
      connectionTimeoutMillis: CHECK_TIMEOUT_MS,
    });
    // Idle-client errors would otherwise crash the process.
    this.pool.on('error', () => undefined);
    this.redis = new Redis(env.REDIS_URL, {
      maxRetriesPerRequest: 1,
      commandTimeout: CHECK_TIMEOUT_MS,
      lazyConnect: true,
    });
    this.redis.on('error', () => undefined);
  }

  async checkDb(): Promise<Probe> {
    try {
      await this.pool.query('SELECT 1');
      return 'up';
    } catch {
      return 'down';
    }
  }

  async checkRedis(): Promise<Probe> {
    try {
      if (this.redis.status === 'wait') await this.redis.connect();
      return (await this.redis.ping()) === 'PONG' ? 'up' : 'down';
    } catch {
      return 'down';
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.redis.disconnect();
    await this.pool.end();
  }
}
