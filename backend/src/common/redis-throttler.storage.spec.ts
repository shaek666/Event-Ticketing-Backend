import { describe, expect, it, jest } from '@jest/globals';
import type { Env } from '../config/env.js';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';

function storageWith(evalImpl: () => Promise<unknown>) {
  const storage = new RedisThrottlerStorage({ REDIS_URL: 'redis://127.0.0.1:1' } as Env);
  const stub = { eval: jest.fn(evalImpl), disconnect: jest.fn() };
  (storage as unknown as { redis: unknown }).redis = stub;
  return storage;
}

describe('RedisThrottlerStorage outage behaviour', () => {
  const down = () => Promise.reject(new Error('ECONNREFUSED'));

  it('fails open for the default throttler', async () => {
    const storage = storageWith(down);
    await expect(storage.increment('k', 60_000, 100, 60_000, 'default')).resolves.toEqual({
      totalHits: 0,
      timeToExpire: 0,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
  });

  it('fails closed for the auth throttler', async () => {
    const storage = storageWith(down);
    await expect(storage.increment('k', 60_000, 10, 60_000, 'auth')).rejects.toThrow(
      'ECONNREFUSED',
    );
  });

  it('maps a Redis reply to a storage record', async () => {
    const storage = storageWith(() => Promise.resolve([11, 59_500, 1, 60_000]));
    await expect(storage.increment('k', 60_000, 10, 60_000, 'auth')).resolves.toEqual({
      totalHits: 11,
      timeToExpire: 60,
      isBlocked: true,
      timeToBlockExpire: 60,
    });
  });
});
