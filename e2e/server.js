// The application as in production, on a new database with the demo data.
// Playwright starts and stops it (playwright.config.js).
import { randomBytes } from 'node:crypto';
import { E2E_DATABASE, createSchema, recreateDatabase, urlOf, withDatabase } from '../load/database.js';
import { PASSWORD, PORT } from './settings.js';

await recreateDatabase(E2E_DATABASE);
await withDatabase(urlOf('DATABASE_OWNER_URL', E2E_DATABASE), createSchema);

Object.assign(process.env, {
  NODE_ENV: 'production',
  PORT: String(PORT),
  DATABASE_URL: urlOf('DATABASE_URL', E2E_DATABASE),
  SESSION_SECRET: randomBytes(32).toString('hex'),
  DEMO_PASSWORD: PASSWORD,
  PAYMENT_PROVIDER: 'mock',
  // The tests count on these, whatever .env says.
  HOLD_TTL_SECONDS: '300',
  MAX_SEATS_PER_RESERVATION: '20',
  MAX_ACTIVE_HOLDS: '2',
});
await import('../server/src/cli/seed.js');
await import('../server/src/server.js');
