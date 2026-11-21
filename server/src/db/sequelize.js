import { Sequelize } from 'sequelize';

/**
 * Creates a Sequelize instance for PostgreSQL.
 *
 * @param {string} url Connection URL.
 * @param {{ logging?: boolean | ((sql: string) => void), poolMax?: number }} [options]
 * @returns {Sequelize}
 */
export function createSequelize(url, { logging = false, poolMax = 10 } = {}) {
  return new Sequelize(url, {
    dialect: 'postgres',
    logging,
    // The planner overrates our queries and then spends longer compiling them than
    // running them (docs/capacity.md).
    dialectOptions: { options: '-c jit=off' },
    pool: { max: poolMax, min: 0, idle: 10_000, acquire: 15_000 },
  });
}
