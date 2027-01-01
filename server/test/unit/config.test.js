import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../src/config/index.js';

const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  SESSION_SECRET: 'a-sufficiently-long-secret',
};

describe('config', () => {
  it('D7: applies the documented defaults', () => {
    const config = loadConfig(base);
    expect(config).toMatchObject({
      env: 'development',
      port: 3000,
      trustProxy: 0,
      holdTtlSeconds: 300,
      maxSeatsPerReservation: 20,
      maxActiveHolds: 2,
      cancelCutoffHours: 24,
      maxCapacity: 5000,
      sweepIntervalSeconds: 10,
      paymentProvider: 'mock',
    });
  });

  it('FR-R7: reads numbers such as the length of a hold from the environment', () => {
    expect(loadConfig({ ...base, PORT: '8080', HOLD_TTL_SECONDS: '3' })).toMatchObject({
      port: 8080,
      holdTtlSeconds: 3,
    });
  });

  it('refuses to start without a database URL', () => {
    expect(() => loadConfig({ SESSION_SECRET: base.SESSION_SECRET })).toThrow(ConfigError);
  });

  it('rejects a too-short session secret and non-positive numbers', () => {
    expect(() => loadConfig({ ...base, SESSION_SECRET: 'short' })).toThrow(/SESSION_SECRET/);
    expect(() => loadConfig({ ...base, MAX_ACTIVE_HOLDS: '0' })).toThrow(/MAX_ACTIVE_HOLDS/);
  });

  const stripeKeys = { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_PUBLISHABLE_KEY: 'pk_test_x' };

  it.each(Object.keys(stripeKeys))('requires %s only when the Stripe provider is selected', (name) => {
    const env = { ...base, ...stripeKeys, PAYMENT_PROVIDER: 'stripe' };
    expect(loadConfig(env).paymentProvider).toBe('stripe');
    expect(() => loadConfig({ ...env, [name]: '' })).toThrow(new RegExp(`${name}: required`));
    expect(loadConfig({ ...base, [name]: '' }).paymentProvider).toBe('mock');
  });

  it.each([
    ['STRIPE_SECRET_KEY', 'sk_live_x'],
    ['STRIPE_SECRET_KEY', 'pk_test_x'],
    ['STRIPE_PUBLISHABLE_KEY', 'pk_live_x'],
    ['STRIPE_PUBLISHABLE_KEY', 'sk_test_x'],
  ])('refuses %s=%s: live keys take real money, and a secret key must not reach the browser', (name, key) => {
    expect(() => loadConfig({ ...base, ...stripeKeys, [name]: key })).toThrow(/Only test keys/);
  });

  it('requires a long session secret in production', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production' })).toThrow(/32 characters/);
  });

  it('returns an immutable object', () => {
    const config = loadConfig(base);
    expect(Object.isFrozen(config)).toBe(true);
  });
});
