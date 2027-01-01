// Fills a database with the demonstration (demoData.js): npm run db:seed
import { loadConfig } from '../config/index.js';
import { createSequelize } from '../db/sequelize.js';
import { DEMO_EMAILS, addDemoData } from './demoData.js';

/** For local use only. In production the script wants a password of its own. */
const DEMO_PASSWORD = 'demo-password-2027';
const password = process.env.DEMO_PASSWORD || DEMO_PASSWORD;

const config = loadConfig();
// One of the accounts is an admin, and the password above is public.
if (config.env === 'production' && (password === DEMO_PASSWORD || password.length < 12)) {
  console.error('Set DEMO_PASSWORD to a secret of at least 12 characters to add demo data in production.');
  process.exit(1);
}

const sequelize = createSequelize(config.databaseUrl);
try {
  const added = await addDemoData({ sequelize, config, password });
  console.log(`Added ${added.events} demo events and ${added.reservations} reservations.`);
  console.log(`Demo accounts: ${DEMO_EMAILS.join(', ')}, and buyer01 to buyer40@example.com.`);
  console.log(`Their password is ${process.env.DEMO_PASSWORD ? 'the one you set' : 'in server/src/cli/seed.js'}.`);
} finally {
  await sequelize.close();
}
