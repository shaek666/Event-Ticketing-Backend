import { holdTtlMs, loadEnv } from './env.js';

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

  it('enables the expiry worker and sweeper by default and parses their flags', () => {
    const env = loadEnv(valid);
    expect(env.EXPIRY_WORKER_ENABLED).toBe(true);
    expect(env.SWEEPER_ENABLED).toBe(true);
    const off = loadEnv({ ...valid, EXPIRY_WORKER_ENABLED: 'false', SWEEPER_ENABLED: 'false' });
    expect(off.EXPIRY_WORKER_ENABLED).toBe(false);
    expect(off.SWEEPER_ENABLED).toBe(false);
  });
});

describe('production hardening', () => {
  const placeholder = 'change-me-to-a-random-string-of-at-least-32-chars';

  it('rejects the .env.example placeholder secret in production', () => {
    expect(() =>
      loadEnv({ ...valid, NODE_ENV: 'production', JWT_ACCESS_SECRET: placeholder }),
    ).toThrow(/JWT_ACCESS_SECRET: is the .env.example placeholder/);
    expect(() =>
      loadEnv({ ...valid, NODE_ENV: 'production', JWT_ACCESS_SECRET: placeholder.toUpperCase() }),
    ).toThrow(/JWT_ACCESS_SECRET/);
  });

  it('accepts the placeholder outside production and a real secret in production', () => {
    expect(loadEnv({ ...valid, JWT_ACCESS_SECRET: placeholder }).JWT_ACCESS_SECRET).toBe(
      placeholder,
    );
    expect(loadEnv({ ...valid, NODE_ENV: 'production' }).NODE_ENV).toBe('production');
  });

  it('rejects PORT 0 and out-of-range ports', () => {
    expect(() => loadEnv({ ...valid, PORT: '0' })).toThrow(/PORT/);
    expect(() => loadEnv({ ...valid, PORT: '65536' })).toThrow(/PORT/);
    expect(loadEnv({ ...valid, PORT: '1' }).PORT).toBe(1);
  });
});

describe('COOKIE_SECURE', () => {
  it('defaults to true only in production', () => {
    expect(loadEnv(valid).COOKIE_SECURE).toBe(false);
    expect(loadEnv({ ...valid, NODE_ENV: 'test' }).COOKIE_SECURE).toBe(false);
    expect(loadEnv({ ...valid, NODE_ENV: 'production' }).COOKIE_SECURE).toBe(true);
  });

  it('an explicit value wins over NODE_ENV', () => {
    expect(
      loadEnv({ ...valid, NODE_ENV: 'production', COOKIE_SECURE: 'false' }).COOKIE_SECURE,
    ).toBe(false);
    expect(loadEnv({ ...valid, COOKIE_SECURE: 'true' }).COOKIE_SECURE).toBe(true);
  });

  it('rejects values other than true or false', () => {
    expect(() => loadEnv({ ...valid, COOKIE_SECURE: 'yes' })).toThrow(/COOKIE_SECURE/);
  });
});

describe('database pool and transaction settings', () => {
  it('defaults to a 10-connection pool, 5 s maxWait and 10 s timeout', () => {
    const env = loadEnv(valid);
    expect(env.DB_POOL_MAX).toBe(10);
    expect(env.DB_TX_MAX_WAIT_MS).toBe(5000);
    expect(env.DB_TX_TIMEOUT_MS).toBe(10_000);
  });

  it('coerces overrides and rejects a pool size outside 1-100', () => {
    const env = loadEnv({
      ...valid,
      DB_POOL_MAX: '20',
      DB_TX_MAX_WAIT_MS: '8000',
      DB_TX_TIMEOUT_MS: '15000',
    });
    expect(env.DB_POOL_MAX).toBe(20);
    expect(env.DB_TX_MAX_WAIT_MS).toBe(8000);
    expect(env.DB_TX_TIMEOUT_MS).toBe(15_000);
    expect(() => loadEnv({ ...valid, DB_POOL_MAX: '0' })).toThrow(/DB_POOL_MAX/);
    expect(() => loadEnv({ ...valid, DB_POOL_MAX: '101' })).toThrow(/DB_POOL_MAX/);
    expect(() => loadEnv({ ...valid, DB_POOL_MAX: '2.5' })).toThrow(/DB_POOL_MAX/);
    expect(() => loadEnv({ ...valid, DB_TX_MAX_WAIT_MS: '0' })).toThrow(/DB_TX_MAX_WAIT_MS/);
  });
});

describe('holdTtlMs', () => {
  it('uses HOLD_TTL_MINUTES', () => {
    expect(holdTtlMs(loadEnv({ ...valid, HOLD_TTL_MINUTES: '15' }))).toBe(15 * 60_000);
  });

  it('honours HOLD_TTL_SECONDS_OVERRIDE only when NODE_ENV is test', () => {
    const override = { ...valid, HOLD_TTL_SECONDS_OVERRIDE: '1' };
    expect(holdTtlMs(loadEnv({ ...override, NODE_ENV: 'test' }))).toBe(1000);
    expect(holdTtlMs(loadEnv({ ...override, NODE_ENV: 'production' }))).toBe(10 * 60_000);
    expect(holdTtlMs(loadEnv({ ...override, NODE_ENV: 'development' }))).toBe(10 * 60_000);
  });
});
