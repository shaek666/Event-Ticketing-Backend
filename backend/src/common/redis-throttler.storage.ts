import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import { Redis } from 'ioredis';
import { ENV, type Env } from '../config/env.js';

export const THROTTLE_KEY_PREFIX = 'throttle:';
const WARN_INTERVAL_MS = 30_000;

type ThrottlerStorageRecord = Awaited<ReturnType<ThrottlerStorage['increment']>>;

/**
 * One atomic step: if the key is blocked, report the block; otherwise INCR the hit counter
 * (PEXPIRE on the first hit) and open a block when the limit is exceeded.
 * Returns { hits, hitTtlMs, blocked, blockTtlMs }.
 */
const INCREMENT_SCRIPT = `
local blockTtl = redis.call('PTTL', KEYS[2])
if blockTtl > 0 then
  local current = tonumber(redis.call('GET', KEYS[1]) or '0')
  return { current, redis.call('PTTL', KEYS[1]), 1, blockTtl }
end
local hits = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if hits == 1 or ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
if hits > tonumber(ARGV[2]) then
  redis.call('SET', KEYS[2], '1', 'PX', ARGV[3])
  return { hits, ttl, 1, tonumber(ARGV[3]) }
end
return { hits, ttl, 0, 0 }
`;

/**
 * Redis-backed throttler storage so limits are shared by every API instance.
 * Custom rather than @nest-lab/throttler-storage-redis, which does not declare Nest 12 support;
 * this is a single Lua script (atomic INCR + PEXPIRE + block) over the existing ioredis client.
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage, OnModuleDestroy {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private lastWarnAt = 0;
  private redis: Redis;

  constructor(@Inject(ENV) env: Env) {
    this.redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, lazyConnect: true });
    this.redis.on('error', (err: Error) => this.warn(`Redis client error: ${err.message}`));
  }

  /** At most one warning per interval so an outage does not flood the logs. */
  private warn(message: string): void {
    const now = Date.now();
    if (now - this.lastWarnAt < WARN_INTERVAL_MS) return;
    this.lastWarnAt = now;
    this.logger.warn(message);
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const hitKey = `${THROTTLE_KEY_PREFIX}${throttlerName}:${key}`;
    let result: [number, number, number, number];
    try {
      result = (await this.redis.eval(
        INCREMENT_SCRIPT,
        2,
        hitKey,
        `${hitKey}:blocked`,
        ttl,
        limit,
        blockDuration,
      )) as [number, number, number, number];
    } catch (err) {
      // `auth` fails closed (credential protection); everything else fails open so a Redis outage
      // does not take down browsing/booking.
      if (throttlerName === 'auth') throw err;
      this.warn(`Rate limiting unavailable, failing open: ${(err as Error).message}`);
      return { totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 };
    }
    const [hits, hitTtlMs, blocked, blockTtlMs] = result;
    return {
      totalHits: hits,
      timeToExpire: Math.max(0, Math.ceil(hitTtlMs / 1000)),
      isBlocked: blocked === 1,
      timeToBlockExpire: Math.ceil(blockTtlMs / 1000),
    };
  }

  async onModuleDestroy(): Promise<void> {
    this.redis.disconnect();
  }
}
