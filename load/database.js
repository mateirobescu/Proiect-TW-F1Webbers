import { createMigrator } from '../server/src/db/migrate.js';
import { createSequelize } from '../server/src/db/sequelize.js';

/** The load test works on copies of its own seed, never on the development or test database. */
export const SEED_DATABASE = 'tickets_load_seed';
export const RUN_DATABASE = 'tickets_load';
/** The end-to-end tests start from an empty one every time. */
export const E2E_DATABASE = 'tickets_e2e';
/** The tests of the demo data and of the audit check look at a whole database. */
export const DEMO_TEST_DATABASE = 'tickets_test_demo';
/** The live demonstration (demo/run.js) starts from a new one every time. */
export const DEMO_DATABASE = 'tickets_demo';
const OURS = [SEED_DATABASE, RUN_DATABASE, E2E_DATABASE, DEMO_TEST_DATABASE, DEMO_DATABASE];

/** The address of `database` on the server that `variable` points to. Only a local server is accepted. */
export function urlOf(variable, database) {
  const value = process.env[variable];
  if (!value) throw new Error(`${variable} is not set. Copy .env.example to .env first.`);
  const url = new URL(value);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error(`${variable} must point to this computer: the load test drops and creates databases.`);
  }
  if (database) url.pathname = `/${database}`;
  return url.href;
}

/** Opens a connection, runs `work` and closes it again. */
export async function withDatabase(url, work, options) {
  const db = createSequelize(url, options);
  try {
    return await work(db);
  } finally {
    await db.close();
  }
}

/** Statements about whole databases, sent from the development database. */
const asOwner = (work) => withDatabase(urlOf('DATABASE_OWNER_URL'), work);

export const databaseExists = (name) =>
  asOwner(async (db) => {
    const [found] = await db.query('SELECT 1 FROM pg_database WHERE datname = $name', { bind: { name } });
    return found.length > 0;
  });

/** Drops `name`, which must be one of the databases above. */
export async function dropDatabase(name) {
  if (!OURS.includes(name)) throw new Error(`Refusing to drop ${name}`);
  await asOwner((db) => db.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
}

/** Replaces `name` by an empty database, or by a copy of `template`. */
export async function recreateDatabase(name, template) {
  await dropDatabase(name);
  await asOwner((db) => db.query(`CREATE DATABASE ${name} ${template ? `TEMPLATE ${template}` : ''}`));
}

/** Tables and rights in a new database. Needs a connection of the owner. */
export async function createSchema(db) {
  // What docker/initdb does for the development and test databases.
  await db.query('GRANT USAGE ON SCHEMA public TO app_runtime');
  await db.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public
                    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime`);
  await db.query('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_runtime');
  await createMigrator(db, { logger: undefined }).up();
}
