import { ROLES, TICKET_STATUSES, pageQueryFields } from '@f1/shared';
import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../middleware/session.js';
import { searchText, validate } from '../middleware/validate.js';

const params = z.object({ id: z.uuid() });
const listQuery = z.strictObject({
  q: searchText,
  status: z.enum(TICKET_STATUSES).optional(),
  ...pageQueryFields({ sortFields: ['startsAt'], defaultSort: 'startsAt', defaultOrder: 'desc' }),
});

/**
 * The tickets of whoever asks (FR-T1). Every role may buy tickets, so every
 * role has this list.
 *
 * @param {{ tickets: ReturnType<import('../../services/tickets.js').createTicketService> }} deps
 */
export function createTicketsRouter({ tickets }) {
  const router = Router();
  const users = requireRole(...ROLES);

  router.get('/tickets', users, validate({ query: listQuery }), async (req, res) => {
    res.json(await tickets.list(req.user, req.valid.query));
  });
  router.get('/tickets/:id', users, validate({ params }), async (req, res) => {
    res.json({ ticket: await tickets.get(req.user, req.valid.params.id) });
  });

  return router;
}
