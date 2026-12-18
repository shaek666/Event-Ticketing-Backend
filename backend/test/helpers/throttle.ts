import { Redis } from 'ioredis';

/** Deletes only the rate-limit counters (`throttle:*`) in the test Redis DB so specs don't leak 429s. */
export async function flushThrottle(): Promise<void> {
  const redis = new Redis(process.env.REDIS_URL!);
  try {
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', 'throttle:*', 'COUNT', 200);
      cursor = next;
      if (keys.length) await redis.del(...keys);
    } while (cursor !== '0');
  } finally {
    redis.disconnect();
  }
}
