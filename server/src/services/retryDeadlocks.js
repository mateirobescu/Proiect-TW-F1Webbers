/** PostgreSQL ends one of several transactions that wait for each other with this SQLSTATE. */
const DEADLOCK = '40P01';

/**
 * Runs a whole transaction again if PostgreSQL chose it to break a deadlock.
 * The fixed lock order should prevent that; this covers a mistake in it.
 *
 * @template T
 * @param {() => Promise<T>} work Must start its own transaction.
 * @param {number} [attempts]
 * @returns {Promise<T>}
 */
export async function retryDeadlocks(work, attempts = 3) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      if (error?.original?.code !== DEADLOCK || attempt >= attempts) throw error;
    }
  }
}
