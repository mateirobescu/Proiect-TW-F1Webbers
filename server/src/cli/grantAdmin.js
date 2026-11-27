// Makes a registered account an admin: npm run admin:grant -- someone@example.com
import { loadConfig } from '../config/index.js';
import { createSequelize } from '../db/sequelize.js';
import { SystemClock } from '../domain/clock.js';
import { AppError } from '../domain/errors.js';
import { createServices } from '../services/index.js';

const email = process.argv[2];
if (!email) {
  console.error('Usage: npm run admin:grant -- <e-mail of a registered account>');
  process.exit(1);
}

const config = loadConfig();
const sequelize = createSequelize(config.databaseUrl);
try {
  const { users } = createServices({ sequelize, clock: new SystemClock(), config });
  const user = await users.grantAdmin(email);
  console.log(`${user.email} is an admin.`);
} catch (error) {
  if (!(error instanceof AppError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
