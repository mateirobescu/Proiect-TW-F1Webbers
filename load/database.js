import { createSequelize } from '../server/src/db/sequelize.js';

/** The load test works on copies of its own seed, never on the development or test database. */
export const SEED_DATABASE = 'tickets_load_seed';
export const RUN_DATABASE = 'tickets_load';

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

/** Drops `name`, which must be one of the two databases above. */
export async function dropDatabase(name) {
  if (![SEED_DATABASE, RUN_DATABASE].includes(name)) throw new Error(`Refusing to drop ${name}`);
  await asOwner((db) => db.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
}

/** Replaces `name` by an empty database, or by a copy of `template`. */
export async function recreateDatabase(name, template) {
  await dropDatabase(name);
  await asOwner((db) => db.query(`CREATE DATABASE ${name} ${template ? `TEMPLATE ${template}` : ''}`));
}
