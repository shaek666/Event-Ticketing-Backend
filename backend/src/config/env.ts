import { z } from 'zod';

const booleanString = z.enum(['true', 'false']).transform((value) => value === 'true');

const csv = z.string().transform((value) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean),
);

/** Values copied from .env.example start with this; they must never reach production. */
const PLACEHOLDER_PREFIX = 'change-me';

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1),
    JWT_ACCESS_SECRET: z.string().min(32, 'must be at least 32 characters'),
    JWT_ACCESS_TTL: z.coerce.number().int().positive().default(900),
    REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(7),
    HOLD_TTL_MINUTES: z.coerce.number().int().positive().default(10),
    /** Test-only: hold lifetime in seconds, ignored unless NODE_ENV is test. */
    HOLD_TTL_SECONDS_OVERRIDE: z.coerce.number().int().positive().optional(),
    EXPIRY_WORKER_ENABLED: booleanString.default(true),
    SWEEPER_ENABLED: booleanString.default(true),
    PLATFORM_FEE_BPS: z.coerce.number().int().min(0).max(10000).default(1000),
    CURRENCY: z.string().min(1).default('BDT'),
    CORS_ORIGINS: csv.default(() => ['http://localhost:5173']),
    THROTTLE_TTL_MS: z.coerce.number().int().positive().default(60_000),
    THROTTLE_LIMIT: z.coerce.number().int().positive().default(100),
    TRUST_PROXY: booleanString.default(false),
    /** `Secure` flag on the refresh cookie. Defaults to NODE_ENV === 'production'. */
    COOKIE_SECURE: booleanString.optional(),
    /** Max Postgres connections in the API's pool (node-postgres `max`). */
    DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    /** How long an interactive transaction may wait for a pooled connection before failing (P2028). */
    DB_TX_MAX_WAIT_MS: z.coerce.number().int().positive().default(5000),
    /** How long an interactive transaction may run before Prisma rolls it back. */
    DB_TX_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  })
  .superRefine((env, ctx) => {
    if (
      env.NODE_ENV === 'production' &&
      env.JWT_ACCESS_SECRET.toLowerCase().startsWith(PLACEHOLDER_PREFIX)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_ACCESS_SECRET'],
        message: 'is the .env.example placeholder; set a real secret in production',
      });
    }
  })
  .transform((env) => ({
    ...env,
    COOKIE_SECURE: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
  }));

export type Env = z.infer<typeof envSchema>;

/** Injection token for the validated environment. */
export const ENV = Symbol('ENV');

/** Validates raw environment variables; throws one error naming every invalid or missing key. */
export function loadEnv(raw: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${problems}`);
  }
  return result.data;
}

/** How long an unpaid hold keeps its seats. */
export function holdTtlMs(env: Env): number {
  if (env.NODE_ENV === 'test' && env.HOLD_TTL_SECONDS_OVERRIDE !== undefined) {
    return env.HOLD_TTL_SECONDS_OVERRIDE * 1000;
  }
  return env.HOLD_TTL_MINUTES * 60_000;
}
