import { ROLES } from '@f1/shared';
import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../middleware/session.js';
import { validate } from '../middleware/validate.js';

const params = z.object({ id: z.uuid() });

/**
 * What happened to a reservation or ticket, from the audit log (FR-U5). Who may
 * read which history, the service checks. There are only GET routes: no
 * request can change the log (FR-U4).
 *
 * @param {{ auditTrail: ReturnType<import('../../services/auditTrail.js').createAuditTrailService> }} deps
 */
export function createHistoryRouter({ auditTrail }) {
  const router = Router();
  const users = requireRole(...ROLES);

  router.get('/reservations/:id/history', users, validate({ params }), async (req, res) => {
    res.json({ history: await auditTrail.ofReservation(req.user, req.valid.params.id) });
  });
  router.get('/tickets/:id/history', users, validate({ params }), async (req, res) => {
    res.json({ history: await auditTrail.ofTicket(req.user, req.valid.params.id) });
  });

  return router;
}
