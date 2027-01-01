import { createMigrator } from '../../src/db/migrate.js';
import { createSequelize } from '../../src/db/sequelize.js';
import { getTestEnv } from './env.js';

/**
 * Runs once before the integration project: migrates the test database as the
 * owner role. Later this becomes the template database that test files clone
 * (docs/testing.md section 2.1).
 */
export default async function setup() {
  const { TEST_DATABASE_OWNER_URL } = getTestEnv();
  if (!TEST_DATABASE_OWNER_URL) {
    throw new Error(
      'TEST_DATABASE_OWNER_URL is not set. Copy .env.example to .env and run `npm run db:up`.',
    );
  }

  const sequelize = createSequelize(TEST_DATABASE_OWNER_URL);
  try {
    await sequelize.authenticate();
    await createMigrator(sequelize, { logger: undefined }).up();
    // Start every run from empty business tables. audit_log is not listed (and
    // cannot be truncated: INV-5); it has no foreign keys, so CASCADE leaves it alone.
    await sequelize.query(
      'TRUNCATE users, events, seats, reservations, tickets, payments, sessions RESTART IDENTITY CASCADE',
    );
    await sequelize.query('UPDATE settings SET registration_open = true');
  } catch (error) {
    throw new Error(
      `Cannot prepare the test database (is it running? try \`npm run db:up\`): ${error.message}`,
    );
  } finally {
    await sequelize.close();
  }
}
