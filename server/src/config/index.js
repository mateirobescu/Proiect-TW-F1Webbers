import { z } from 'zod';

const positiveInt = (fallback) => z.coerce.number().int().positive().default(fallback);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: positiveInt(3000),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DB_POOL_MAX: positiveInt(10),
  SESSION_SECRET: z.string().min(16, 'SESSION_SECRET must be at least 16 characters'),
  SESSION_TTL_HOURS: positiveInt(168),
  LOGIN_MAX_FAILURES: positiveInt(10),
  LOGIN_WINDOW_SECONDS: positiveInt(900),
  HOLD_TTL_SECONDS: positiveInt(300),
  MAX_SEATS_PER_RESERVATION: positiveInt(20),
  MAX_ACTIVE_HOLDS: positiveInt(2),
  MAX_HOLD_REQUESTS_PER_MINUTE: positiveInt(30),
  CANCEL_CUTOFF_HOURS: positiveInt(24),
  MAX_CAPACITY: positiveInt(5000),
  SWEEP_INTERVAL_SECONDS: positiveInt(10),
  PAYMENT_PROVIDER: z.enum(['mock', 'stripe']).default('mock'),
  STRIPE_SECRET_KEY: z.string().optional(),
});

/** Thrown when the environment does not describe a valid configuration. */
export class ConfigError extends Error {
  /** @param {string[]} problems One human-readable line per invalid variable. */
  constructor(problems) {
    super(`Invalid configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/**
 * Parses and validates environment variables once, at startup.
 * The application refuses to start on invalid values (architecture.md §9).
 *
 * @param {Record<string, string | undefined>} [env] Defaults to `process.env`.
 * @returns {Readonly<{
 *   env: 'development' | 'test' | 'production',
 *   port: number,
 *   trustProxy: number,
 *   databaseUrl: string,
 *   dbPoolMax: number,
 *   sessionSecret: string,
 *   sessionTtlHours: number,
 *   loginMaxFailures: number,
 *   loginWindowSeconds: number,
 *   holdTtlSeconds: number,
 *   maxSeatsPerReservation: number,
 *   maxActiveHolds: number,
 *   maxHoldRequestsPerMinute: number,
 *   cancelCutoffHours: number,
 *   maxCapacity: number,
 *   sweepIntervalSeconds: number,
 *   paymentProvider: 'mock' | 'stripe',
 *   stripeSecretKey: string | undefined,
 * }>} Immutable configuration object.
 * @throws {ConfigError} If any variable is missing or invalid.
 */
export function loadConfig(env = process.env) {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  }
  const v = parsed.data;

  const problems = [];
  if (v.PAYMENT_PROVIDER === 'stripe' && !v.STRIPE_SECRET_KEY) {
    problems.push('STRIPE_SECRET_KEY: required when PAYMENT_PROVIDER=stripe');
  }
  if (v.NODE_ENV === 'production' && v.SESSION_SECRET.length < 32) {
    problems.push('SESSION_SECRET: must be at least 32 characters in production');
  }
  if (problems.length > 0) throw new ConfigError(problems);

  return Object.freeze({
    env: v.NODE_ENV,
    port: v.PORT,
    trustProxy: v.TRUST_PROXY,
    databaseUrl: v.DATABASE_URL,
    dbPoolMax: v.DB_POOL_MAX,
    sessionSecret: v.SESSION_SECRET,
    sessionTtlHours: v.SESSION_TTL_HOURS,
    loginMaxFailures: v.LOGIN_MAX_FAILURES,
    loginWindowSeconds: v.LOGIN_WINDOW_SECONDS,
    holdTtlSeconds: v.HOLD_TTL_SECONDS,
    maxSeatsPerReservation: v.MAX_SEATS_PER_RESERVATION,
    maxActiveHolds: v.MAX_ACTIVE_HOLDS,
    maxHoldRequestsPerMinute: v.MAX_HOLD_REQUESTS_PER_MINUTE,
    cancelCutoffHours: v.CANCEL_CUTOFF_HOURS,
    maxCapacity: v.MAX_CAPACITY,
    sweepIntervalSeconds: v.SWEEP_INTERVAL_SECONDS,
    paymentProvider: v.PAYMENT_PROVIDER,
    stripeSecretKey: v.STRIPE_SECRET_KEY,
  });
}
