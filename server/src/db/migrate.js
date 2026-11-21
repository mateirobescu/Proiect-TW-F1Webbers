import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SequelizeStorage, Umzug } from 'umzug';

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

/**
 * Builds the migration runner. Migrations are ES modules exporting
 * `up({ context })` and `down({ context })`, where `context` is the Sequelize
 * QueryInterface. Run them with the owner role: the runtime role has no DDL rights.
 *
 * @param {import('sequelize').Sequelize} sequelize Connection using the owner role.
 * @param {{ logger?: Console | undefined }} [options] Pass `logger: undefined` to silence output.
 * @returns {Umzug} The configured runner.
 */
export function createMigrator(sequelize, { logger } = { logger: console }) {
  return new Umzug({
    migrations: {
      glob: ['*.js', { cwd: migrationsDir }],
      resolve: ({ name, path: filePath, context }) => ({
        name,
        up: async () => (await import(pathToFileURL(filePath).href)).up({ context }),
        down: async () => (await import(pathToFileURL(filePath).href)).down({ context }),
      }),
    },
    context: sequelize.getQueryInterface(),
    storage: new SequelizeStorage({ sequelize }),
    logger,
  });
}
