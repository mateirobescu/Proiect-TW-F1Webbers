import { Router } from 'express';
import { AppError } from '../../domain/errors.js';

/**
 * Liveness plus database check: `GET /health`.
 *
 * @param {{ sequelize: import('sequelize').Sequelize, clock: { now(): Date } }} deps
 * @returns {Router}
 */
export function createHealthRouter({ sequelize, clock }) {
  const router = Router();

  router.get('/health', async (req, res, next) => {
    try {
      await sequelize.authenticate();
    } catch {
      return next(new AppError('SERVICE_UNAVAILABLE', 'Database is not reachable'));
    }
    return res.json({ status: 'ok', db: 'up', time: clock.now().toISOString() });
  });

  return router;
}
