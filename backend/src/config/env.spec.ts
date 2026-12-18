import { loadEnv } from './env.js';

const valid = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379/0',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
  CORS_ORIGINS: 'http://localhost:5173, https://app.example.com',
};

describe('loadEnv', () => {
  it('throws listing the missing keys', () => {
    expect(() => loadEnv({})).toThrow(/DATABASE_URL/);
  });

  it('rejects a JWT_ACCESS_SECRET shorter than 32 chars', () => {
    expect(() => loadEnv({ ...valid, JWT_ACCESS_SECRET: 'x'.repeat(16) })).toThrow(
      /JWT_ACCESS_SECRET/,
    );
  });

  it('applies defaults and parses lists', () => {
    const env = loadEnv(valid);
    expect(env.HOLD_TTL_MINUTES).toBe(10);
    expect(env.PLATFORM_FEE_BPS).toBe(1000);
    expect(env.CURRENCY).toBe('BDT');
    expect(env.JWT_ACCESS_TTL).toBe(900);
    expect(env.REFRESH_TTL_DAYS).toBe(7);
    expect(env.TRUST_PROXY).toBe(false);
    expect(env.CORS_ORIGINS).toEqual(['http://localhost:5173', 'https://app.example.com']);
  });

  it('coerces numerics and parses TRUST_PROXY booleans', () => {
    const env = loadEnv({ ...valid, PORT: '4000', HOLD_TTL_MINUTES: '15', TRUST_PROXY: 'true' });
    expect(env.PORT).toBe(4000);
    expect(env.HOLD_TTL_MINUTES).toBe(15);
    expect(env.TRUST_PROXY).toBe(true);
    expect(loadEnv({ ...valid, TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(false);
  });
});
