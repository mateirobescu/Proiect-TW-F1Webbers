import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/index.js';
import { withRetries } from '../../src/payments/index.js';
import { createMockProvider } from '../../src/payments/mock.js';
import { createServices } from '../../src/services/index.js';
import { FakeClock } from './fakeClock.js';

/** Logger that collects errors instead of printing them. */
export function createSilentLogger() {
  const errors = [];
  return { errors, error: (...args) => errors.push(args) };
}

/**
 * Builds an app for tests with a fake clock, a silent logger and a mock payment
 * provider that gives up after 50 ms instead of seconds.
 *
 * @param {{ sequelize: object, env?: Record<string, string>, cardForm?: object }} options With a
 *   `cardForm` the provider asks for a card, as Stripe does.
 */
export function buildTestApp({ sequelize, env = {}, cardForm }) {
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://unused',
    SESSION_SECRET: 'test-only-session-secret-0123456789',
    ...env,
  });
  const clock = new FakeClock();
  const logger = createSilentLogger();
  const payments = Object.assign(createMockProvider(), { cardForm });
  const services = createServices({
    sequelize,
    clock,
    config,
    payments: withRetries(payments, { timeoutMs: 50 }),
  });
  const app = createApp({ config, sequelize, clock, services, logger });
  return { app, config, clock, logger, payments, services };
}
